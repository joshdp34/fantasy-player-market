utc <- function(value) format(as.POSIXct(value, tz = "UTC"), "%Y-%m-%dT%H:%M:%SZ", tz = "UTC")
source_time <- function(value) {
  if (is.null(value)) return(NULL)
  if (inherits(value, "POSIXt")) return(utc(value))
  # nflreadr's release metadata uses explicit US Eastern abbreviations.
  if (grepl(" (EST|EDT)$", value)) return(utc(as.POSIXct(sub(" (EST|EDT)$", "", value), tz = "America/New_York")))
  if (grepl(" (UTC|GMT)$", value)) return(utc(as.POSIXct(sub(" (UTC|GMT)$", "", value), tz = "UTC")))
  if (grepl("Z$", value)) return(utc(as.POSIXct(value, format = "%Y-%m-%dT%H:%M:%S", tz = "UTC")))
  NULL
}
json <- function(value) as.character(jsonlite::toJSON(value, auto_unbox = TRUE, null = "null", na = "null", digits = NA))
sha <- function(value) digest::digest(value, algo = "sha256", serialize = FALSE)
write_utf8 <- function(value, path) writeBin(charToRaw(enc2utf8(value)), path)
require_columns <- function(data, columns, name) {
  missing <- setdiff(columns, names(data))
  if (length(missing)) stop(name, " missing required columns: ", paste(missing, collapse = ", "))
}

load_sources <- function(season, cached = FALSE) {
  options(nflreadr.cache = "off", timeout = 300)
  dir.create(".data-cache", showWarnings = FALSE)
  loaders <- list(
    stats = function() nflreadr::load_player_stats(season, summary_level = "week"),
    games = function() nflreadr::load_schedules(season),
    rosters = function() nflreadr::load_rosters_weekly(season),
    previous_rosters = function() nflreadr::load_rosters_weekly(season - 1),
    snaps = function() nflreadr::load_snap_counts(season),
    pbp = function() nflreadr::load_pbp(season)
  )
  urls <- c(
    stats = sprintf("https://github.com/nflverse/nflverse-data/releases/download/stats_player/stats_player_week_%d.rds", season),
    games = "https://github.com/nflverse/nfldata/raw/master/data/games.rds",
    rosters = sprintf("https://github.com/nflverse/nflverse-data/releases/download/weekly_rosters/roster_weekly_%d.rds", season),
    previous_rosters = sprintf("https://github.com/nflverse/nflverse-data/releases/download/weekly_rosters/roster_weekly_%d.rds", season - 1),
    snaps = sprintf("https://github.com/nflverse/nflverse-data/releases/download/snap_counts/snap_counts_%d.rds", season),
    pbp = sprintf("https://github.com/nflverse/nflverse-data/releases/download/pbp/play_by_play_%d.rds", season)
  )
  data <- list(); sources <- list()
  for (name in names(loaders)) {
    path <- file.path(".data-cache", sprintf("%s-%d.rds", name, season))
    if (!cached || !file.exists(path)) saveRDS(loaders[[name]](), path)
    value <- readRDS(path)
    updated <- attr(value, "nflverse_timestamp")
    # load_schedules may manufacture nflverse_timestamp from Sys.time(); it is not upstream freshness.
    sources[[name]] <- list(name = name, url = unname(urls[[name]]), sha256 = digest::digest(file = path, algo = "sha256"), updatedAt = if (name == "games") NULL else source_time(updated))
    data[[name]] <- as.data.frame(value)
  }
  list(data = data, sources = sources)
}

normalize_stats <- function(row) {
  mapping <- c(passing_yards = "passing_yards", passing_touchdowns = "passing_tds", interceptions = "passing_interceptions", rushing_yards = "rushing_yards", rushing_touchdowns = "rushing_tds", receptions = "receptions", receiving_yards = "receiving_yards", receiving_touchdowns = "receiving_tds", fumbles_lost = "fumbles_lost_total")
  conversions <- c("passing_2pt_conversions", "rushing_2pt_conversions", "receiving_2pt_conversions")
  require_columns(row, c(unname(mapping), conversions), "player stats")
  values <- unlist(row[1, c(unname(mapping), conversions)], use.names = FALSE)
  if (!is.numeric(values) || any(!is.finite(values))) return(NULL)
  result <- as.list(setNames(as.numeric(row[1, unname(mapping)]), names(mapping)))
  result$two_point_conversions <- sum(as.numeric(row[1, conversions]))
  counts <- result[!grepl("_yards$", names(result))]
  if (any(unlist(counts) < 0 | unlist(counts) %% 1 != 0)) stop("Invalid event counts in raw stats")
  result
}

build_records <- function(bundle, season, week, retrieved_at) {
  d <- bundle$data; sources <- bundle$sources
  require_columns(d$stats, c("season", "week", "season_type", "player_id", "position", "game_id", "team", "player_display_name", "attempts", "carries", "targets", "sacks_suffered", "fumbles_total", "punt_returns", "kickoff_returns"), "stats")
  require_columns(d$games, c("season", "week", "game_type", "game_id", "home_team", "away_team", "gametime", "gameday", "home_score", "away_score"), "games")
  require_columns(d$rosters, c("season", "week", "game_type", "gsis_id", "pfr_id", "position", "team", "full_name", "status"), "rosters")
  require_columns(d$snaps, c("game_id", "pfr_player_id", "team", "offense_snaps", "defense_snaps", "st_snaps"), "snaps")
  require_columns(d$pbp, c("game_id", "play_type_nfl", "home_score", "away_score"), "play-by-play")
  games <- d$games[d$games$season == season & d$games$week == week & d$games$game_type == "REG", , drop = FALSE]
  if (!nrow(games) || anyDuplicated(games$game_id)) stop("Missing or duplicate regular-season games")
  stats <- d$stats[d$stats$season == season & d$stats$week == week & d$stats$season_type == "REG" & d$stats$position %in% c("QB", "RB", "WR", "TE"), , drop = FALSE]
  rosters <- d$rosters[d$rosters$season == season & d$rosters$week == week & d$rosters$game_type == "REG" & d$rosters$position %in% c("QB", "RB", "WR", "TE") & !is.na(d$rosters$gsis_id), , drop = FALSE]
  if (!nrow(rosters) || anyDuplicated(rosters$gsis_id) || anyDuplicated(stats$player_id)) stop("Missing roster or ambiguous player/week identities")
  # A player with stats must not disappear because a roster feed omitted them.
  for (i in which(!stats$player_id %in% rosters$gsis_id)) {
    row <- rosters[1, , drop = FALSE]; row[1, ] <- NA
    row$gsis_id <- stats$player_id[i]; row$position <- stats$position[i]; row$team <- stats$team[i]
    row$full_name <- stats$player_display_name[i]; row$status <- "UNKNOWN"
    rosters <- rbind(rosters, row)
  }
  rosters <- rosters[order(rosters$gsis_id), , drop = FALSE]
  game_rows <- list()
  for (i in seq_len(nrow(games))) {
    game <- games[i, ]; plays <- d$pbp[d$pbp$game_id == game$game_id, , drop = FALSE]
    end <- plays[!is.na(plays$play_type_nfl) & plays$play_type_nfl == "END_GAME", , drop = FALSE]
    final <- nrow(end) > 0 && !is.na(game$home_score) && !is.na(game$away_score) && any(end$home_score == game$home_score & end$away_score == game$away_score, na.rm = TRUE)
    kickoff <- as.POSIXct(paste(game$gameday, game$gametime), format = "%Y-%m-%d %H:%M", tz = "America/New_York")
    if (is.na(kickoff)) stop("Missing kickoff for ", game$game_id)
    observed <- sources$pbp$updatedAt
    if (is.null(observed) || observed > retrieved_at) observed <- retrieved_at
    game_rows[[game$game_id]] <- list(id = game$game_id, season = season, week = week, seasonType = "REG", homeTeam = game$home_team, awayTeam = game$away_team, kickoffAt = utc(kickoff), status = if (final) "FINAL" else "UNKNOWN", finalObservedAt = if (final) observed else NULL, evidence = if (final) "nflverse END_GAME marker and matching schedule final scores; timestamp is confirmation time" else "No matching final-game evidence")
  }
  records <- list()
  for (i in seq_len(nrow(rosters))) {
    player <- rosters[i, ]; stat <- stats[stats$player_id == player$gsis_id, , drop = FALSE]
    if (is.na(player$team) || !player$team %in% unique(c(d$games$home_team, d$games$away_team))) stop("Unknown roster team for ", player$gsis_id)
    team_games <- games[games$home_team == player$team | games$away_team == player$team, , drop = FALSE]
    if (nrow(team_games) > 1) stop("Multiple games for roster team ", player$team)
    game <- if (nrow(team_games)) game_rows[[team_games$game_id[1]]] else NULL
    if (nrow(stat) && (is.null(game) || stat$game_id != game$id || stat$team != player$team)) stop("Stats/roster/schedule mismatch for ", player$gsis_id)
    participation <- if (is.null(game)) "BYE" else "UNKNOWN"
    evidence <- list(kind = if (is.null(game)) "SCHEDULE" else "UNRESOLVED", reference = if (is.null(game)) sources$games$url else sources$rosters$url, detail = if (is.null(game)) "Roster team absent from this regular-season week's schedule" else paste("Roster status", player$status, "does not alone establish game participation"))
    normalized <- if (nrow(stat)) normalize_stats(stat) else NULL
    if (!is.null(game)) {
      snaps <- d$snaps[!is.na(d$snaps$pfr_player_id) & d$snaps$pfr_player_id == player$pfr_id & d$snaps$game_id == game$id & d$snaps$team == player$team, , drop = FALSE]
      snaps <- snaps[!is.na(snaps$game_id), , drop = FALSE]
      if (nrow(snaps) > 1) stop("Ambiguous snap-count identity for ", player$gsis_id)
      if (nrow(snaps) == 1 && any(unlist(snaps[c("offense_snaps", "defense_snaps", "st_snaps")]) > 0, na.rm = TRUE)) {
        participation <- "PLAYED"; evidence <- list(kind = "SNAPS", reference = sources$snaps$url, detail = paste("Positive snaps; exact roster pfr_id", player$pfr_id, "and game", game$id))
        # D26: the statistics file has a row only for players with a recorded
        # event, so a covered final game with no row means zero statistics.
        if (!nrow(stat) && stats_cover_game(d$stats, game)) {
          normalized <- zero_stats()
          evidence$detail <- paste(evidence$detail, "; no row in the statistics file, which covers this game, so every raw statistic is zero")
        }
      } else if (nrow(stat)) {
        activity <- c("attempts", "carries", "targets", "sacks_suffered", "fumbles_total", "punt_returns", "kickoff_returns", "passing_2pt_conversions", "rushing_2pt_conversions", "receiving_2pt_conversions")
        if (any(unlist(stat[activity]) > 0, na.rm = TRUE)) {
          participation <- "PLAYED"; evidence <- list(kind = "STATS", reference = sources$stats$url, detail = paste("Positive game event count in weekly player row", player$gsis_id, game$id))
        }
      }
      if (participation == "UNKNOWN") {
        team_listed <- any(!is.na(d$snaps$game_id) & d$snaps$game_id == game$id & d$snaps$team == player$team)
        derived <- roster_derivation(player$status, game$status, team_listed, if (nrow(stat)) stat else NULL)
        if (!is.null(derived)) {
          participation <- derived$participation
          evidence <- list(kind = derived$kind, reference = if (derived$kind == "SNAPS") sources$snaps$url else sources$rosters$url, detail = paste0(derived$detail, " (", player$gsis_id, ", ", game$id, ")"))
          if (participation == "NOT_ON_GAME_ROSTER") { game <- NULL; normalized <- NULL }
          if (participation %in% c("INACTIVE", "DID_NOT_PLAY")) normalized <- NULL
        }
      }
    }
    records[[length(records) + 1L]] <- list(player = list(id = player$gsis_id, name = player$full_name, position = player$position, team = player$team), game = game, participation = participation, stats = normalized, evidence = evidence)
  }
  # D25: players listed on a roster at another point this season but absent
  # from this week's roster. nflverse leaves bye teams out of weekly rosters.
  season_rosters <- d$rosters[d$rosters$season == season & d$rosters$game_type == "REG" & d$rosters$position %in% c("QB", "RB", "WR", "TE") & !is.na(d$rosters$gsis_id) & !is.na(d$rosters$team), , drop = FALSE]
  team_games <- list()
  for (id in games$game_id) { g <- games[games$game_id == id, ]; team_games[[g$home_team]] <- game_rows[[id]]; team_games[[g$away_team]] <- game_rows[[id]] }
  for (id in setdiff(sort(unique(season_rosters$gsis_id)), rosters$gsis_id)) {
    seen <- season_rosters[season_rosters$gsis_id == id, , drop = FALSE]
    records[[length(records) + 1L]] <- absent_record(seen, week, team_games, sources$games$url, sources$rosters$url)
  }
  # D26: players on a roster last season and on no roster this season.
  previous <- d$previous_rosters[d$previous_rosters$game_type == "REG" & d$previous_rosters$position %in% c("QB", "RB", "WR", "TE") & !is.na(d$previous_rosters$gsis_id), , drop = FALSE]
  listed <- vapply(records, function(r) r$player$id, character(1))
  for (id in setdiff(sort(unique(previous$gsis_id)), c(season_rosters$gsis_id, listed))) {
    seen <- previous[previous$gsis_id == id, , drop = FALSE]
    records[[length(records) + 1L]] <- off_rosters_record(seen[which.max(seen$week), ], season, sources$previous_rosters$url)
  }
  records <- records[order(vapply(records, function(r) r$player$id, character(1)))]
  list(records = records, game_ids = sort(games$game_id))
}

zero_stats <- function() list(passing_yards = 0, passing_touchdowns = 0, interceptions = 0, rushing_yards = 0, rushing_touchdowns = 0, receptions = 0, receiving_yards = 0, receiving_touchdowns = 0, fumbles_lost = 0, two_point_conversions = 0)

# D26: the statistics file covers a game when it has any row for that game.
stats_cover_game <- function(stats, game) {
  identical(game$status, "FINAL") && any(!is.na(stats$game_id) & stats$game_id == game$id, na.rm = TRUE)
}

# D26: a no-game record for a player on last season's rosters and on no roster
# this season. It adds no observation and marks the player released.
off_rosters_record <- function(last, season, roster_url) {
  list(player = list(id = last$gsis_id, name = last$full_name, position = last$position, team = "FA"), game = NULL, participation = "NO_GAME", stats = NULL, evidence = list(kind = "ROSTER", reference = roster_url, detail = sprintf("On no %d weekly roster; last listed with %s in %d week %d", season, last$team, last$season, last$week)))
}

# D25: participation derived from the weekly roster status and snap counts for
# a final game. Returns NULL when the evidence still needs manual review. It is
# only called when positive snaps or game events have not established PLAYED.
roster_derivation <- function(status, game_status, team_listed_in_snaps, stat) {
  if (!identical(game_status, "FINAL") || is.na(status)) return(NULL)
  if (!is.null(stat)) {
    values <- unlist(stat[c("passing_yards", "passing_tds", "passing_interceptions", "rushing_yards", "rushing_tds", "receptions", "receiving_yards", "receiving_tds", "fumbles_lost_total")])
    if (any(is.na(values)) || any(values != 0)) return(NULL)
  }
  if (status == "INA") return(list(participation = "INACTIVE", kind = "ROSTER", detail = "Weekly roster lists the player as game-day inactive"))
  if (status == "ACT" && isTRUE(team_listed_in_snaps)) return(list(participation = "DID_NOT_PLAY", kind = "SNAPS", detail = "Active roster player with no snaps in the team's snap counts and no game events"))
  # D27: only reserve lists add no observation; other roster codes score zero.
  if (status == "RES") return(list(participation = "NOT_ON_GAME_ROSTER", kind = "ROSTER", detail = "Weekly roster lists the player on a reserve list"))
  if (status != "ACT") return(list(participation = "INACTIVE", kind = "ROSTER", detail = paste("Weekly roster status", status, "is not on the active roster; the game scores zero")))
  NULL
}

# D25/D27: a record for a player absent from this week's roster. The team comes
# from the nearest earlier roster week this season, or the nearest later one. A
# bye adds no observation; a final team game scores zero.
absent_record <- function(seen, week, team_games, schedule_url, roster_url) {
  earlier <- seen[seen$week < week, , drop = FALSE]
  near <- if (nrow(earlier)) earlier[which.max(earlier$week), ] else seen[which.min(seen$week), ]
  player <- list(id = near$gsis_id, name = near$full_name, position = near$position, team = near$team)
  game <- team_games[[near$team]]
  if (is.null(game))
    return(list(player = player, game = NULL, participation = "BYE", stats = NULL, evidence = list(kind = "SCHEDULE", reference = schedule_url, detail = sprintf("Team %s from the week %d roster has no game this week", near$team, near$week))))
  detail <- sprintf("Absent from this week's roster; listed with %s in week %d", near$team, near$week)
  if (!identical(game$status, "FINAL"))
    return(list(player = player, game = game, participation = "UNKNOWN", stats = NULL, evidence = list(kind = "UNRESOLVED", reference = roster_url, detail = paste0(detail, "; the game is not final"))))
  list(player = player, game = game, participation = "INACTIVE", stats = NULL, evidence = list(kind = "ROSTER", reference = roster_url, detail = paste0(detail, "; the team game scores zero")))
}

manual_overrides <- function(records, path) {
  fields <- c("passing_yards", "passing_touchdowns", "interceptions", "rushing_yards", "rushing_touchdowns", "receptions", "receiving_yards", "receiving_touchdowns", "fumbles_lost", "two_point_conversions")
  rows <- read.csv(path, colClasses = "character", check.names = FALSE, na.strings = "", strip.white = TRUE)
  required <- c("player_id", "game_id", "participation", "game_status", "final_observed_at", fields, "evidence_url", "reason")
  require_columns(rows, required, "manual CSV")
  errors <- character()
  game_resolutions <- list()
  if (!nrow(rows)) stop("Manual CSV has no rows")
  if (anyDuplicated(rows$player_id)) stop("Manual CSV contains duplicate player IDs")
  for (i in seq_len(nrow(rows))) {
    row <- rows[i, ]; index <- which(vapply(records, function(record) identical(record$player$id, row$player_id), logical(1)))
    issues <- character()
    if (!length(index) && identical(row$participation, "NO_GAME")) {
      if (!all(c("player_name", "position") %in% names(row)) || is.na(row$player_id) || !grepl("^00-[0-9]{7}$", row$player_id) || is.na(row$player_name) || !nzchar(trimws(row$player_name)) || !row$position %in% c("QB", "RB", "WR", "TE")) {
        issues <- c(issues, "new NO_GAME player requires provider ID, player_name and position")
      } else {
        records[[length(records) + 1L]] <- list(player = list(id = row$player_id, name = row$player_name, position = row$position, team = "FA"), game = NULL, stats = NULL)
        index <- length(records)
      }
    }
    if (length(index) != 1) issues <- c(issues, "player_id must match one imported player")
    if (is.na(row$evidence_url) || !grepl("^https://", row$evidence_url)) issues <- c(issues, "HTTPS evidence_url required")
    if (is.na(row$reason) || !nzchar(trimws(row$reason))) issues <- c(issues, "reason required")
    if (!row$participation %in% c("PLAYED", "INACTIVE", "DID_NOT_PLAY", "NO_GAME")) issues <- c(issues, "participation must be PLAYED, INACTIVE, DID_NOT_PLAY or NO_GAME")
    if (identical(row$participation, "NO_GAME")) {
      if (!is.na(row$game_id) || !is.na(row$game_status) || !is.na(row$final_observed_at) || any(!is.na(row[fields]))) issues <- c(issues, "NO_GAME requires blank game fields and statistics")
      if (length(issues)) { errors <- c(errors, paste0("CSV row ", i + 1, ": ", paste(issues, collapse = "; "))); next }
      records[[index]][c("game", "stats")] <- list(NULL, NULL); records[[index]]$participation <- "NO_GAME"
      records[[index]]$player$team <- "FA"
      records[[index]]$evidence <- list(kind = "MANUAL", reference = row$evidence_url, detail = "Reviewed released player with no scheduled team game", reason = row$reason)
      next
    }
    values <- suppressWarnings(as.numeric(row[fields])); names(values) <- fields
    if (any(!is.finite(values))) issues <- c(issues, "all raw stats require finite numbers")
    counts <- values[!grepl("_yards$", names(values))]
    if (any(counts < 0 | counts %% 1 != 0, na.rm = TRUE)) issues <- c(issues, "event counts must be nonnegative integers")
    if (row$participation %in% c("INACTIVE", "DID_NOT_PLAY") && any(values != 0, na.rm = TRUE)) issues <- c(issues, "inactive or unused stats must be zero")
    if (!identical(row$game_status, "FINAL") || is.na(row$final_observed_at) || !grepl("^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}Z$", row$final_observed_at)) issues <- c(issues, "FINAL game and UTC final_observed_at required")
    if (length(index) == 1 && (is.null(records[[index]]$game) || is.na(row$game_id) || row$game_id != records[[index]]$game$id)) issues <- c(issues, "game_id does not match the schedule")
    observed <- suppressWarnings(as.POSIXct(row$final_observed_at, format = "%Y-%m-%dT%H:%M:%SZ", tz = "UTC"))
    if (is.na(observed)) issues <- c(issues, "invalid final_observed_at")
    if (length(index) == 1 && !is.null(records[[index]]$game) && !is.na(observed)) {
      kickoff <- as.POSIXct(records[[index]]$game$kickoffAt, format = "%Y-%m-%dT%H:%M:%SZ", tz = "UTC")
      if (observed < kickoff || observed > Sys.time()) issues <- c(issues, "final_observed_at must be between kickoff and now")
    }
    if (!is.na(row$game_id)) {
      signature <- paste(row$game_status, row$final_observed_at, row$evidence_url)
      if (!is.null(game_resolutions[[row$game_id]]) && game_resolutions[[row$game_id]] != signature) issues <- c(issues, "conflicting final-game evidence for the same game")
      game_resolutions[[row$game_id]] <- signature
    }
    if (length(issues)) { errors <- c(errors, paste0("CSV row ", i + 1, ": ", paste(issues, collapse = "; "))); next }
    records[[index]]$participation <- row$participation; records[[index]]$stats <- as.list(values)
    records[[index]]$evidence <- list(kind = "MANUAL", reference = row$evidence_url, detail = paste("Reviewed CSV row", i + 1), reason = row$reason)
    # A game correction applies to every player sharing that game, not one arbitrary row.
    for (j in seq_along(records)) if (!is.null(records[[j]]$game) && records[[j]]$game$id == row$game_id) {
      records[[j]]$game$status <- "FINAL"; records[[j]]$game$finalObservedAt <- row$final_observed_at
      records[[j]]$game$evidence <- paste("Manual final-game evidence:", row$evidence_url)
    }
  }
  if (length(errors)) stop(paste(errors, collapse = "\n"))
  records
}

write_artifact <- function(bundle, season, week, output, manual_csv = NULL) {
  retrieved_at <- utc(Sys.time())
  normalized <- build_records(bundle, season, week, retrieved_at)
  records <- normalized$records
  if (!is.null(manual_csv)) records <- manual_overrides(records, manual_csv)
  dir.create(output, recursive = TRUE, showWarnings = FALSE)
  chunks <- list()
  for (start in seq(1, length(records), by = 40)) {
    part <- records[start:min(start + 39, length(records))]; body <- json(list(records = unname(part)))
    bytes <- nchar(body, type = "bytes")
    if (bytes > 96 * 1024) stop("Chunk exceeds upload limit")
    index <- length(chunks); write_utf8(body, file.path(output, sprintf("chunk-%02d.json", index)))
    chunks[[index + 1]] <- list(sha256 = sha(enc2utf8(body)), bytes = bytes, rows = length(part))
  }
  if (length(chunks) > 48) stop("Dataset exceeds weekly row limit")
  packages <- as.list(vapply(c("nflreadr", "nflfastR", "jsonlite", "digest", "httr2"), function(package) as.character(utils::packageVersion(package)), character(1)))
  packages$R <- as.character(getRversion())
  manifest <- list(schemaVersion = "fpm-nflverse-v1", mode = if (is.null(manual_csv)) "AUTOMATIC" else "MANUAL", season = season, week = week, retrievedAt = retrieved_at, expectedGameIds = unname(as.list(normalized$game_ids)), packages = packages, sources = unname(bundle$sources), chunks = chunks)
  identity <- sha(paste(c(manifest$schemaVersion, manifest$mode, season, week, normalized$game_ids, vapply(chunks, function(chunk) chunk$sha256, character(1))), collapse = "\n"))
  write_utf8(json(manifest), file.path(output, "manifest.json"))
  issues <- vapply(records, function(row) row$participation == "UNKNOWN" || (row$participation == "PLAYED" && is.null(row$stats)) || (!is.null(row$game) && row$game$status != "FINAL"), logical(1))
  preview <- list(importId = identity, season = season, week = week, rows = length(records), unresolvedPlayers = sum(issues), participation = as.list(table(vapply(records, function(row) row$participation, character(1)))), review = lapply(records[issues], function(row) list(playerId = row$player$id, name = row$player$name, gameId = if (is.null(row$game)) NULL else row$game$id, participation = row$participation, missingStats = is.null(row$stats), evidence = row$evidence)))
  write_utf8(json(preview), file.path(output, "preview.json"))
  message("Prepared ", length(records), " rows; ", sum(issues), " players need review. Import ID: ", identity)
  list(manifest = manifest, id = identity, output = output)
}

upload_artifact <- function(artifact, approved = NULL) {
  base <- sub("/+$", "", Sys.getenv("FPM_IMPORT_URL")); token <- Sys.getenv("FPM_IMPORT_TOKEN")
  if (!grepl("^https://", base) && !grepl("^http://(127\\.0\\.0\\.1|localhost):[0-9]+$", base)) stop("FPM_IMPORT_URL must use HTTPS (HTTP allowed only for local loopback)")
  if (nchar(token) < 32) stop("Set FPM_IMPORT_TOKEN to a dedicated import credential")
  if (artifact$manifest$mode == "MANUAL" && !identical(approved, artifact$id)) stop("Review preview.json, then provide --approved-import with its exact import ID")
  request <- function(path, method = "GET", body_path = NULL, approve = FALSE) {
    req <- httr2::request(paste0(base, "/api/imports", path))
    req <- httr2::req_headers(req, Authorization = paste("Bearer", token))
    req <- httr2::req_options(req, followlocation = FALSE)
    if (!is.null(body_path)) req <- httr2::req_body_file(req, body_path, type = "application/json")
    if (approve) req <- httr2::req_headers(req, `X-Approved-Import` = artifact$id)
    req <- httr2::req_method(req, method); req <- httr2::req_timeout(req, 120)
    req <- httr2::req_retry(req, max_tries = 4)
    response <- httr2::req_perform(req)
    httr2::resp_body_json(response, simplifyVector = FALSE)
  }
  registered <- request("", "POST", file.path(artifact$output, "manifest.json"))
  if (!identical(registered$id, artifact$id)) stop("Server import ID differs from local checksum")
  for (index in seq_along(artifact$manifest$chunks) - 1L) request(sprintf("/%s/chunks/%d", artifact$id, index), "PUT", file.path(artifact$output, sprintf("chunk-%02d.json", index)))
  preview <- request(paste0("/", artifact$id, "/preview"))
  write_utf8(json(preview), file.path(artifact$output, "server-preview.json"))
  result <- request(paste0("/", artifact$id, "/complete"), "POST", approve = artifact$manifest$mode == "MANUAL")
  message("Imported ", result$rowCount, " rows. Unresolved evidence still blocks affected players at settlement.")
}
