# Men's college basketball schedule helpers (D33). The importer sources this
# file too, so weeks, kinds and statuses come from one place.

HOOPR_SCHEDULE_URL <- "https://github.com/sportsdataverse/sportsdataverse-data/releases/download/espn_mens_college_basketball_schedules/mbb_schedule_%d.rds"
HOOPR_BOX_URL <- "https://github.com/sportsdataverse/sportsdataverse-data/releases/download/espn_mens_college_basketball_player_boxscores/player_box_%d.rds"
HOOPR_GAME_URL <- "https://www.espn.com/mens-college-basketball/game/_/gameId/%s"

hoopr_utc <- function(value) format(as.POSIXct(value, tz = "UTC"), "%Y-%m-%dT%H:%M:%SZ", tz = "UTC")
chicago_date <- function(value) as.Date(format(as.POSIXct(value, tz = "UTC"), "%Y-%m-%d", tz = "America/Chicago"))

# Week 1 starts on the Monday on or before the first regular-season game.
week_one_start <- function(dates) {
  first <- min(as.Date(dates))
  first - ((as.integer(format(first, "%u")) - 1L))
}
scoring_week <- function(dates, week_one) as.integer(as.numeric(as.Date(dates) - week_one) %/% 7) + 1L

# ESPN marks conference tournament games as regular season. They are the
# regular-season games with a tournament ID between two conference members.
hoopr_kind <- function(season_type, tournament_id, conference_competition) {
  conference <- tolower(as.character(conference_competition)) %in% c("true", "1")
  ifelse(season_type == 3, "POSTSEASON", ifelse(!is.na(tournament_id) & conference, "CONFERENCE_TOURNAMENT", "REGULAR"))
}

hoopr_status <- function(name) {
  map <- c(STATUS_FINAL = "FINAL", STATUS_FULL_TIME = "FINAL", STATUS_SCHEDULED = "SCHEDULED", STATUS_DELAYED = "SCHEDULED",
    STATUS_IN_PROGRESS = "IN_PROGRESS", STATUS_HALFTIME = "IN_PROGRESS", STATUS_END_PERIOD = "IN_PROGRESS",
    STATUS_POSTPONED = "POSTPONED", STATUS_CANCELED = "CANCELLED", STATUS_CANCELLED = "CANCELLED")
  value <- unname(map[as.character(name)])
  ifelse(is.na(value), "UNKNOWN", value)
}

# One row per regular-season, conference tournament or postseason game.
# Preseason exhibitions (season type 1) are left out.
hoopr_games <- function(schedule, season) {
  required <- c("game_id", "season", "season_type", "home_id", "away_id", "game_date", "game_date_time", "time_valid", "status_type_name", "tournament_id", "conference_competition")
  missing <- setdiff(required, names(schedule))
  if (length(missing)) stop("Schedule missing required columns: ", paste(missing, collapse = ", "))
  s <- as.data.frame(schedule)
  s <- s[s$season == season & s$season_type %in% c(2, 3), , drop = FALSE]
  if (!nrow(s) || anyDuplicated(s$game_id)) stop("Missing or duplicate games in the schedule")
  if (any(is.na(s$home_id) | is.na(s$away_id) | s$home_id == s$away_id)) stop("Schedule has games without two teams")
  tip <- as.POSIXct(s$game_date_time, tz = "UTC")
  known <- !is.na(tip) & tolower(as.character(s$time_valid)) %in% c("true", "1")
  date <- ifelse(known, as.character(chicago_date(tip)), as.character(as.Date(s$game_date)))
  kind <- hoopr_kind(s$season_type, s$tournament_id, s$conference_competition)
  regular <- kind == "REGULAR"
  if (!any(regular)) stop("The schedule has no regular-season games")
  week_one <- week_one_start(date[regular])
  week <- scoring_week(date, week_one)
  out <- data.frame(id = as.character(s$game_id), week = week, kind = kind, homeTeam = as.character(s$home_id), awayTeam = as.character(s$away_id),
    kickoffAt = ifelse(known, hoopr_utc(tip), NA_character_), tipoff = ifelse(is.na(tip), NA_character_, hoopr_utc(tip)), date = date, status = hoopr_status(s$status_type_name), stringsAsFactors = FALSE)
  if (any(out$week < 1 | out$week > 30)) stop("Games fall outside weeks 1 to 30")
  out <- out[order(out$week, out$date, out$kickoffAt, out$id), , drop = FALSE]
  rownames(out) <- NULL
  attr(out, "week_one") <- week_one
  out
}

# Every Division I team has an ESPN conference ID. Their opponents without one
# are outside Division I.
division_one_teams <- function(schedule) {
  s <- as.data.frame(schedule)
  sort(unique(as.character(c(s$home_id[!is.na(s$home_conference_id)], s$away_id[!is.na(s$away_conference_id)]))))
}

normalize_hoopr_schedule <- function(schedule, season, retrieved_at) {
  games <- hoopr_games(schedule, season)
  if (nrow(games) > 8000) stop("The schedule has more than 8000 games")
  rows <- lapply(seq_len(nrow(games)), function(i) {
    g <- games[i, ]
    list(id = g$id, week = g$week, kind = g$kind, homeTeam = g$homeTeam, awayTeam = g$awayTeam,
      kickoffAt = if (is.na(g$kickoffAt)) NULL else g$kickoffAt,
      # A final status in the schedule file does not replace the import's own evidence.
      status = if (g$status == "FINAL") "SCHEDULED" else g$status)
  })
  list(league = "NCAAM", season = season, retrievedAt = retrieved_at, source = sprintf(HOOPR_SCHEDULE_URL, season), complete = TRUE,
    weekOneStartsOn = format(attr(games, "week_one")), teams = hoopr_teams(schedule, games), games = rows)
}

# Display names for the teams in the games, from ESPN's short display name
# (for example "Penn State") or else its location. A team with neither is left
# out and shown by its ID.
hoopr_teams <- function(schedule, games) {
  s <- as.data.frame(schedule)
  pick <- function(side, column) if (paste0(side, "_", column) %in% names(s)) as.character(s[[paste0(side, "_", column)]]) else rep(NA_character_, nrow(s))
  side <- function(prefix) data.frame(id = as.character(s[[paste0(prefix, "_id")]]),
    name = ifelse(is.na(pick(prefix, "short_display_name")) | !nzchar(trimws(pick(prefix, "short_display_name"))), pick(prefix, "location"), pick(prefix, "short_display_name")),
    abbreviation = pick(prefix, "abbreviation"), stringsAsFactors = FALSE)
  all <- rbind(side("home"), side("away"))
  all <- all[all$id %in% c(games$homeTeam, games$awayTeam) & !is.na(all$name) & nzchar(trimws(all$name)), , drop = FALSE]
  all$name <- substr(trimws(all$name), 1, 80)
  all$abbreviation <- ifelse(is.na(all$abbreviation) | !nzchar(trimws(all$abbreviation)) | nchar(trimws(all$abbreviation)) > 12, NA_character_, trimws(all$abbreviation))
  all <- all[!duplicated(all$id, fromLast = TRUE), , drop = FALSE]
  all <- all[order(all$id), , drop = FALSE]
  lapply(seq_len(nrow(all)), function(i) list(id = all$id[i], name = all$name[i], abbreviation = if (is.na(all$abbreviation[i])) NULL else all$abbreviation[i]))
}
