.libPaths(c(normalizePath(".r-library"), .libPaths()))
options(nflreadr.cache = "memory", timeout = 300)
dir.create(".data-cache", showWarnings = FALSE)
load_cached <- function(name, loader) {
  path <- file.path(".data-cache", paste0(name, ".rds"))
  if (!file.exists(path)) saveRDS(loader(), path)
  readRDS(path)
}
stats <- load_cached("stats-2025", function() nflreadr::load_player_stats(2025, summary_level = "week"))
games <- load_cached("games-2025", function() nflreadr::load_schedules(2025))
rosters <- load_cached("rosters-2025", function() nflreadr::load_rosters_weekly(2025))
snaps <- load_cached("snaps-2025", function() nflreadr::load_snap_counts(2025))
pbp <- load_cached("pbp-2025", function() nflreadr::load_pbp(2025))
for (name in c("stats", "games", "rosters", "snaps", "pbp")) {
  data <- get(name)
  cat("\n", name, nrow(data), "rows\n", paste(names(data), collapse = ", "), "\n")
  print(attributes(data)[grepl("nflverse", names(attributes(data)))])
}
print(as.data.frame(stats)[stats$week == 1 & stats$position == "QB", intersect(c("player_id", "player_display_name", "game_id", "team", "passing_yards", "fumbles_lost_total"), names(stats))])
print(tail(as.data.frame(pbp)[pbp$game_id == games$game_id[1], intersect(c("play_type", "play_type_nfl", "desc", "time_of_day", "game_date", "game_seconds_remaining"), names(pbp))], 4))
print(table(rosters$status, rosters$status_description_abbr, useNA = "ifany"))
