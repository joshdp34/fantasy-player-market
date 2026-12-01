normalize_schedule <- function(games, season, retrieved_at) {
  required <- c("season", "game_type", "game_id", "week", "home_team", "away_team", "gameday", "gametime")
  if (!all(required %in% names(games))) stop("Schedule columns are incomplete")
  games <- games[games$season == season & games$game_type == "REG", , drop = FALSE]
  if (!nrow(games) || anyDuplicated(games$game_id) || !identical(sort(unique(as.integer(games$week))), 1:18)) stop("A complete 18-week schedule is required")
  rows <- lapply(seq_len(nrow(games)), function(i) {
    g <- games[i, ]
    kickoff <- as.POSIXct(paste(g$gameday, g$gametime), format = "%Y-%m-%d %H:%M", tz = "America/New_York")
    known <- !is.na(kickoff) && !is.na(g$gametime)
    list(id = g$game_id, week = as.integer(g$week), homeTeam = g$home_team, awayTeam = g$away_team,
      kickoffAt = if (known) format(kickoff, "%Y-%m-%dT%H:%M:%SZ", tz = "UTC") else NULL,
      # Scores do not prove a game is final. Settlement requires final evidence from the stats import.
      status = if (known) "SCHEDULED" else "UNKNOWN")
  })
  list(season = season, retrievedAt = retrieved_at, source = "https://github.com/nflverse/nfldata/raw/master/data/games.rds", complete = TRUE, games = rows)
}
