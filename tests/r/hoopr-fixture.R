# Fictional 2025-26 week 1 in hoopR's release-file shape. Teams 1, 2 and 3 are
# Division I; team 900 has no conference and is outside Division I.
hoopr_fixture <- function() {
  game <- function(id, type, home, away, tip, status, tournament = NA, conference = "true", home_conf = 10, away_conf = 10, valid = "true") {
    data.frame(game_id = id, season = 2026, season_type = type, home_id = home, away_id = away, home_conference_id = home_conf, away_conference_id = away_conf,
      game_date = as.Date(format(as.POSIXct(tip, tz = "UTC"), tz = "America/New_York")), game_date_time = as.POSIXct(tip, tz = "UTC"),
      time_valid = valid, status_type_name = status, tournament_id = tournament, conference_competition = conference, stringsAsFactors = FALSE)
  }
  schedule <- rbind(
    game(500, 1, 1, 900, "2025-10-30T23:00:00Z", "STATUS_FINAL", away_conf = NA, conference = "false"),
    game(501, 2, 1, 2, "2025-11-04T01:00:00Z", "STATUS_FINAL"),
    game(508, 2, 3, 900, "2025-11-05T01:00:00Z", "STATUS_FINAL", home_conf = 11, away_conf = NA, conference = "false"),
    game(502, 2, 1, 900, "2025-11-08T19:00:00Z", "STATUS_FINAL", away_conf = NA, conference = "false"),
    game(504, 2, 3, 1, "2025-11-09T20:00:00Z", "STATUS_POSTPONED", home_conf = 11, conference = "false"),
    # Sunday 11:30 p.m. in Chicago is Monday in UTC; it stays in week 1.
    game(503, 2, 2, 3, "2025-11-10T05:30:00Z", "STATUS_FINAL", away_conf = 11, conference = "false"),
    game(505, 2, 1, 3, "2025-11-12T01:00:00Z", "STATUS_SCHEDULED", away_conf = 11, conference = "false"),
    game(506, 2, 1, 2, "2026-03-12T01:00:00Z", "STATUS_SCHEDULED", tournament = 7),
    game(509, 2, 2, 3, "2026-03-13T01:00:00Z", "STATUS_SCHEDULED", tournament = 70, away_conf = 11, conference = "false"),
    game(507, 3, 2, 3, "2026-03-20T01:00:00Z", "STATUS_SCHEDULED", tournament = 22, away_conf = 11, conference = "false")
  )
  row <- function(game_id, tip, athlete, name, position, team, minutes, dnp = FALSE, stats = c(0, 0, 0, 0, 0, 0)) {
    if (dnp) stats <- rep(NA_integer_, 6)
    data.frame(game_id = game_id, game_date_time = as.POSIXct(tip, tz = "UTC"), athlete_id = athlete, athlete_display_name = name, athlete_position_abbreviation = position,
      team_id = team, minutes = minutes, did_not_play = dnp, points = stats[1], rebounds = stats[2], assists = stats[3], steals = stats[4], blocks = stats[5], turnovers = stats[6], stringsAsFactors = FALSE)
  }
  t501 <- "2025-11-04T01:00:00Z"; t502 <- "2025-11-08T19:00:00Z"; t503 <- "2025-11-10T05:30:00Z"; t508 <- "2025-11-05T01:00:00Z"
  box <- rbind(
    row(501, t501, 11, "Avery Stone", "G", 1, 30, stats = c(20, 8, 4, 2, 1, 3)),
    row(502, t502, 11, "Avery Stone", "G", 1, 25, stats = c(10, 2, 1, 0, 0, 1)),
    row(501, t501, 12, "Blake Rivers", "PF", 1, NA, dnp = TRUE),
    row(502, t502, 12, "Blake Rivers", "PF", 1, 0),
    # A rebound in zero minutes is a played game (D33 item 9).
    row(501, t501, 13, "Casey Moore", "C", 1, 0, stats = c(0, 1, 0, 0, 0, 0)),
    row(501, t501, 14, "Drew Hale", "ATH", 1, 12, stats = c(4, 1, 0, 0, 0, 0)),
    row(501, t501, 21, "Emery Park", "SG", 2, 33, stats = c(15, 3, 6, 1, 0, 2)),
    row(503, t503, 21, "Emery Park", "SG", 2, 28, stats = c(9, 4, 2, 0, 0, 1)),
    row(501, t501, 22, "Harper Quinn", "G", 2, 18, stats = c(6, 2, 1, 0, 0, 0)),
    row(508, t508, 22, "Harper Quinn", "G", 3, 20, stats = c(8, 3, 2, 1, 0, 2)),
    row(508, t508, 31, "Finley Cross", "F", 3, 35, stats = c(22, 9, 1, 0, 2, 2)),
    row(502, t502, 91, "Gray Lane", "G", 900, 30, stats = c(12, 2, 2, 0, 0, 1)),
    row(500, "2025-10-30T23:00:00Z", 11, "Avery Stone", "G", 1, 20, stats = c(8, 1, 1, 0, 0, 0))
  )
  stamp <- as.POSIXct("2025-11-10T12:00:00Z", format = "%Y-%m-%dT%H:%M:%SZ", tz = "UTC")
  attr(box, "hoopR_timestamp") <- stamp; attr(schedule, "hoopR_timestamp") <- stamp
  list(box = box, schedule = schedule)
}

write_hoopr_fixture <- function(directory) {
  fixture <- hoopr_fixture()
  dir.create(directory, recursive = TRUE, showWarnings = FALSE)
  saveRDS(fixture$box, file.path(directory, "mbb-player-box-2026.rds"))
  saveRDS(fixture$schedule, file.path(directory, "mbb-schedule-2026.rds"))
}
