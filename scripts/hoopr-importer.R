# Builds one fpm-hoopr-v1 scoring week (D33) for men's college basketball.
# A record is one Division I player's week: every game his team played, each
# with its participation, statistics and evidence. See src/shared/hoopr-contract.ts.
source("scripts/nflverse-importer.R")
source("scripts/hoopr-schedule.R")

HOOPR_CHUNK_BYTES <- 256 * 1024
HOOPR_CHUNK_RECORDS <- 200
HOOPR_MAX_CHUNKS <- 48
HOOPR_PACKAGES <- c("hoopR", "data.table", "jsonlite", "digest", "httr2")
BOX_STATS <- c("points", "rebounds", "assists", "steals", "blocks", "turnovers")
BOX_COLUMNS <- c("game_id", "game_date_time", "athlete_id", "athlete_display_name", "athlete_position_abbreviation", "team_id", "minutes", "did_not_play", BOX_STATS)

# ESPN uses G, F and C, with occasional PG, SG, SF and PF. ATH and blank
# positions are left for review.
map_position <- function(value) {
  value <- toupper(trimws(as.character(value)))
  out <- rep(NA_character_, length(value))
  out[value %in% c("G", "PG", "SG")] <- "G"
  out[value %in% c("F", "SF", "PF")] <- "F"
  out[value == "C"] <- "C"
  out
}

# Release files from the sportsdataverse data repository, cached like the NFL sources.
load_hoopr_sources <- function(season, cached = FALSE, cache_dir = ".data-cache") {
  options(timeout = 300)
  dir.create(cache_dir, showWarnings = FALSE, recursive = TRUE)
  loaders <- list(mbb_player_box = function() hoopR::load_mbb_player_box(season), mbb_schedule = function() hoopR::load_mbb_schedule(season))
  urls <- c(mbb_player_box = sprintf(HOOPR_BOX_URL, season), mbb_schedule = sprintf(HOOPR_SCHEDULE_URL, season))
  data <- list(); sources <- list()
  for (name in names(loaders)) {
    path <- file.path(cache_dir, sprintf("%s-%d.rds", gsub("_", "-", name), season))
    if (!cached || !file.exists(path)) saveRDS(loaders[[name]](), path)
    value <- readRDS(path)
    stamp <- attr(value, "hoopR_timestamp")
    sources[[name]] <- list(name = name, url = unname(urls[[name]]), sha256 = digest::digest(file = path, algo = "sha256"), updatedAt = if (inherits(stamp, "POSIXt")) hoopr_utc(stamp) else NULL)
    data[[name]] <- as.data.frame(value)
  }
  list(data = data, sources = sources, season = season)
}

normalize_box <- function(box) {
  missing <- setdiff(BOX_COLUMNS, names(box))
  if (length(missing)) stop("Box score missing required columns: ", paste(missing, collapse = ", "))
  box <- as.data.frame(box)[, BOX_COLUMNS]
  box$game_id <- as.character(box$game_id); box$athlete_id <- as.character(box$athlete_id); box$team_id <- as.character(box$team_id)
  box$game_date_time <- as.POSIXct(box$game_date_time, tz = "UTC")
  box$did_not_play <- tolower(as.character(box$did_not_play)) %in% c("true", "1")
  box[!is.na(box$athlete_id) & !is.na(box$team_id), , drop = FALSE]
}

# Sunday night: the release files arrive the next morning, so the week's games
# come straight from ESPN. Statuses come from the scoreboard for each day.
load_live_week <- function(games) {
  days <- seq(min(as.Date(games$date)) - 1, max(as.Date(games$date)) + 1, by = "day")
  board <- do.call(rbind, lapply(days, function(day) {
    value <- suppressMessages(hoopR::espn_mbb_scoreboard(format(day, "%Y%m%d")))
    if (is.null(value) || !nrow(value)) return(NULL)
    data.frame(id = as.character(value$game_id), status = hoopr_status(value$status_name), stringsAsFactors = FALSE)
  }))
  board <- unique(board)
  status <- setNames(rep("UNKNOWN", nrow(games)), games$id)
  known <- board[board$id %in% games$id, , drop = FALSE]
  status[known$id] <- known$status
  finals <- names(status)[status == "FINAL"]
  box <- do.call(rbind, lapply(finals, function(id) {
    value <- tryCatch(suppressMessages(hoopR::espn_mbb_player_box(as.integer(id))), error = function(error) NULL)
    if (is.null(value) || !nrow(value)) return(NULL)
    normalize_box(value)
  }))
  list(status = status, box = box)
}

stat_list <- function(row) {
  values <- as.numeric(unlist(row[BOX_STATS]))
  if (any(is.na(values))) return(NULL)
  if (any(values < 0 | values %% 1 != 0)) stop("Invalid basketball statistics in the box score")
  as.list(setNames(as.integer(values), BOX_STATS))
}

# One game of a player's week.
appearance <- function(game, team, row, team_rows, season_over = FALSE) {
  minutes_of <- function(row) {
    value <- if (is.null(row)) NA else as.numeric(row$minutes)
    if (is.na(value)) return(NULL)
    if (value < 0 || value %% 1 != 0) stop("Invalid minutes in the box score")
    as.integer(value)
  }
  entry <- function(participation, kind, detail, minutes = NULL, dnp = FALSE, stats = NULL) {
    list(game = game, participation = participation, minutes = minutes, didNotPlay = dnp, stats = stats, evidence = list(kind = kind, detail = detail))
  }
  if (game$status %in% c("POSTPONED", "CANCELLED")) return(entry("GAME_NOT_PLAYED", "SCHEDULE", paste("ESPN lists the game as", tolower(game$status))))
  # D33 item 10: once the season is over, a game that never became final was not played.
  if (game$status != "FINAL" && season_over) return(entry("GAME_NOT_PLAYED", "SEASON_ENDED", paste("The season ended with the game", tolower(game$status))))
  if (game$status != "FINAL") return(entry("UNKNOWN", "UNRESOLVED", paste("Game status is", game$status)))
  if (!team_rows) return(entry("UNKNOWN", "UNRESOLVED", paste("The final box score has no rows for team", team)))
  # D33 item 8: no row in the team's final box score is no observation.
  if (is.null(row)) return(entry("ABSENT", "BOX_SCORE", "No row in the final box score"))
  minutes <- minutes_of(row); stats <- stat_list(row)
  if (isTRUE(row$did_not_play)) {
    if (!is.null(stats) && any(unlist(stats) != 0)) return(entry("UNKNOWN", "UNRESOLVED", "Flagged did not play with recorded statistics", minutes, TRUE, stats))
    return(entry("DID_NOT_PLAY", "BOX_SCORE", "Box score flags did not play", minutes, TRUE, stats))
  }
  if (is.null(minutes)) return(entry("UNKNOWN", "UNRESOLVED", "Box score row has no minutes", NULL, FALSE, stats))
  if (is.null(stats)) return(entry("UNKNOWN", "UNRESOLVED", "Box score row has missing statistics", minutes))
  if (minutes > 0) return(entry("PLAYED", "BOX_SCORE", sprintf("%d minutes in the final box score", minutes), minutes, FALSE, stats))
  # D33 item 9: zero minutes with a recorded statistic is a played game.
  if (any(unlist(stats) != 0)) return(entry("PLAYED", "BOX_SCORE", "Zero minutes with recorded statistics in the final box score", minutes, FALSE, stats))
  # D33 item 7: zero minutes, no flag and no statistics is a zero-point game.
  entry("DID_NOT_PLAY", "BOX_SCORE", "Zero minutes in the final box score", minutes, FALSE, stats)
}

# games: this week's rows from hoopr_games with final statuses applied.
# box: every box score row of the season through this week.
# season_over: the season's last game was more than a day before retrieval (D33 item 10).
build_hoopr_records <- function(games, box, teams, season, observed_at, season_over = FALSE) {
  week <- unique(games$week)
  if (length(week) != 1) stop("Records cover one week")
  week_box <- box[box$game_id %in% games$id, , drop = FALSE]
  if (anyDuplicated(week_box[c("game_id", "athlete_id")])) stop("Duplicate player rows in a box score")
  # The roster is every Division I player seen this season through this week,
  # with his latest team, name and listed position.
  seen <- box[box$team_id %in% teams, , drop = FALSE]
  seen <- seen[order(seen$athlete_id, seen$game_date_time, seen$game_id), , drop = FALSE]
  seen$mapped <- map_position(seen$athlete_position_abbreviation)
  latest <- seen[!duplicated(seen$athlete_id, fromLast = TRUE), , drop = FALSE]
  positioned <- seen[!is.na(seen$mapped), , drop = FALSE]
  position <- setNames(positioned$mapped, positioned$athlete_id)[!duplicated(positioned$athlete_id, fromLast = TRUE)]
  game_objects <- lapply(seq_len(nrow(games)), function(i) {
    g <- games[i, ]
    final <- g$status == "FINAL"
    if (is.na(g$tipoff)) stop("Game ", g$id, " has no tip-off date")
    list(id = g$id, season = season, week = g$week, kind = g$kind, homeTeam = g$homeTeam, awayTeam = g$awayTeam,
      kickoffAt = g$tipoff, status = g$status,
      # Confirmation time, never earlier than the tip-off.
      finalObservedAt = if (final) max(observed_at, g$tipoff) else NULL,
      reference = sprintf(HOOPR_GAME_URL, g$id))
  })
  names(game_objects) <- games$id
  team_listed <- unique(paste(week_box$game_id, week_box$team_id))
  rows_by_key <- split(seq_len(nrow(week_box)), paste(week_box$game_id, week_box$athlete_id))
  records <- list(); review <- list()
  for (i in seq_len(nrow(latest))) {
    p <- latest[i, ]; id <- p$athlete_id; team <- p$team_id
    if (is.na(position[id])) {
      review[[length(review) + 1L]] <- list(playerId = id, name = p$athlete_display_name, issue = "No G, F or C position in any box score row")
      next
    }
    team_games <- games$id[games$homeTeam == team | games$awayTeam == team]
    elsewhere <- week_box$game_id[week_box$athlete_id == id & week_box$team_id != team]
    if (length(elsewhere)) review[[length(review) + 1L]] <- list(playerId = id, name = p$athlete_display_name, issue = paste("Changed teams; rows for another team in", paste(elsewhere, collapse = ", "), "are not counted"))
    if (length(team_games) > 7) stop("Team ", team, " has more than seven games in week ", week)
    appearances <- lapply(team_games, function(game_id) {
      index <- rows_by_key[[paste(game_id, id)]]
      row <- if (length(index) && week_box$team_id[index] == team) week_box[index, , drop = FALSE] else NULL
      appearance(game_objects[[game_id]], team, row, paste(game_id, team) %in% team_listed, season_over)
    })
    records[[length(records) + 1L]] <- list(player = list(id = id, name = p$athlete_display_name, position = unname(position[id]), team = team), games = appearances)
  }
  records <- records[order(vapply(records, function(r) r$player$id, character(1)))]
  list(records = records, review = review, game_ids = games$id)
}

# Both paths feed build_hoopr_records the same inputs: this week's games with
# their statuses, and the season's box score rows through the week.
hoopr_week_inputs <- function(bundle, week, source = c("release", "live")) {
  source <- match.arg(source)
  season <- bundle$season
  all_games <- hoopr_games(bundle$data$mbb_schedule, season)
  games <- all_games[all_games$week == week, , drop = FALSE]
  if (!nrow(games)) stop("No games in week ", week)
  box <- normalize_box(bundle$data$mbb_player_box)
  end <- max(as.Date(games$date))
  box <- box[!is.na(box$game_date_time) & chicago_date(box$game_date_time) <= end, , drop = FALSE]
  sources <- bundle$sources
  if (source == "live") {
    live <- load_live_week(games)
    games$status <- unname(live$status[games$id])
    box <- rbind(box[!box$game_id %in% games$id, , drop = FALSE], if (is.null(live$box)) NULL else live$box)
    rows <- if (is.null(live$box)) data.frame() else live$box[order(live$box$game_id, live$box$athlete_id), setdiff(BOX_COLUMNS, "game_date_time")]
    sources$espn <- list(name = "espn_mbb_player_box", url = "https://site.api.espn.com/apis/site/v2/sports/basketball/mens-college-basketball/summary", sha256 = sha(enc2utf8(json(rows))), updatedAt = NULL)
  } else {
    # A game the release schedule calls final but the box file lacks stays unresolved.
    games$status[games$status == "FINAL" & !games$id %in% box$game_id] <- "UNKNOWN"
  }
  last_tip <- suppressWarnings(max(as.POSIXct(all_games$tipoff, format = "%Y-%m-%dT%H:%M:%SZ", tz = "UTC"), na.rm = TRUE))
  list(games = games, box = box, teams = division_one_teams(bundle$data$mbb_schedule), sources = unname(sources), source = source, last_tip = last_tip)
}

write_hoopr_artifact <- function(bundle, week, output, source = "release") {
  inputs <- hoopr_week_inputs(bundle, week, source)
  retrieved_at <- utc(Sys.time())
  # Release files confirm a final game at their upload time; a live read confirms it now.
  stamp <- bundle$sources$mbb_player_box$updatedAt
  observed <- if (source == "release" && !is.null(stamp) && stamp <= retrieved_at) stamp else retrieved_at
  over <- is.finite(inputs$last_tip) && as.POSIXct(retrieved_at, format = "%Y-%m-%dT%H:%M:%SZ", tz = "UTC") > inputs$last_tip + 86400
  built <- build_hoopr_records(inputs$games, inputs$box, inputs$teams, bundle$season, observed, over)
  records <- built$records
  if (!length(records)) stop("No Division I players in week ", week)
  dir.create(output, recursive = TRUE, showWarnings = FALSE)
  unlink(list.files(output, pattern = "^chunk-[0-9]+\\.json$", full.names = TRUE))
  # Each record is serialized once; a chunk body is {"records":[...]}, the
  # same text json() writes for the list.
  bodies <- vapply(records, json, character(1)); sizes <- nchar(bodies, type = "bytes")
  if (any(sizes + 13 > HOOPR_CHUNK_BYTES)) stop("One player record exceeds the chunk limit")
  chunks <- list(); start <- 1L
  while (start <= length(bodies)) {
    end <- start; total <- 13 + sizes[start]
    while (end < length(bodies) && end - start + 1L < HOOPR_CHUNK_RECORDS && total + 1 + sizes[end + 1L] <= HOOPR_CHUNK_BYTES) { end <- end + 1L; total <- total + 1 + sizes[end] }
    body <- paste0('{"records":[', paste(bodies[start:end], collapse = ","), "]}")
    index <- length(chunks)
    write_utf8(body, file.path(output, sprintf("chunk-%02d.json", index)))
    chunks[[index + 1L]] <- list(sha256 = sha(enc2utf8(body)), bytes = nchar(body, type = "bytes"), rows = end - start + 1L)
    start <- end + 1L
  }
  if (length(chunks) > HOOPR_MAX_CHUNKS) stop("Week has more than ", HOOPR_MAX_CHUNKS, " chunks")
  packages <- as.list(vapply(HOOPR_PACKAGES, function(package) as.character(utils::packageVersion(package)), character(1)))
  packages$R <- as.character(getRversion())
  manifest <- list(schemaVersion = "fpm-hoopr-v1", mode = "AUTOMATIC", season = bundle$season, week = week, retrievedAt = retrieved_at,
    expectedGameIds = unname(as.list(built$game_ids)), packages = packages, sources = inputs$sources, chunks = chunks)
  identity <- sha(paste(c(manifest$schemaVersion, manifest$mode, bundle$season, week, built$game_ids, vapply(chunks, function(chunk) chunk$sha256, character(1))), collapse = "\n"))
  write_utf8(json(manifest), file.path(output, "manifest.json"))
  # Only regular-season games can block a player at settlement.
  issues <- list()
  for (record in records) for (row in record$games) if (row$game$kind == "REGULAR" && (row$participation == "UNKNOWN" || (row$participation != "GAME_NOT_PLAYED" && row$game$status != "FINAL")))
    issues[[length(issues) + 1L]] <- list(playerId = record$player$id, name = record$player$name, gameId = row$game$id, participation = row$participation, detail = row$evidence$detail)
  participation <- table(unlist(lapply(records, function(r) vapply(r$games, function(g) g$participation, character(1)))))
  preview <- list(importId = identity, season = bundle$season, week = week, source = source, players = length(records), games = length(built$game_ids),
    finalGames = sum(inputs$games$status == "FINAL"), participation = as.list(participation), unresolved = issues, review = built$review)
  write_utf8(json(preview), file.path(output, "preview.json"))
  message(sprintf("Prepared week %d: %d players in %d chunks, %d of %d games final; %d unresolved regular-season rows, %d players for review. Import ID: %s",
    week, length(records), length(chunks), preview$finalGames, length(built$game_ids), length(issues), length(built$review), identity))
  list(manifest = manifest, id = identity, output = output, records = records, preview = preview)
}
