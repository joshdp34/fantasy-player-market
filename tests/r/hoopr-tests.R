.libPaths(c(normalizePath(".r-library"), .libPaths()))
source("scripts/hoopr-importer.R")
source("tests/r/hoopr-fixture.R")
expect_error <- function(fn, pattern) {
  message <- tryCatch({fn(); "NO ERROR"}, error = function(error) conditionMessage(error))
  if (!grepl(pattern, message)) stop("Expected an error matching ", pattern, ", got: ", message)
}

# Positions, kinds, statuses and weeks.
stopifnot(identical(map_position(c("G", "PG", "SG", "F", "SF", "PF", "C", "ATH", "", NA)), c("G", "G", "G", "F", "F", "F", "C", NA, NA, NA)))
stopifnot(identical(hoopr_kind(c(2, 2, 2, 3), c(NA, 7, 70, 22), c("true", "true", "false", "false")), c("REGULAR", "CONFERENCE_TOURNAMENT", "REGULAR", "POSTSEASON")))
stopifnot(identical(hoopr_status(c("STATUS_FINAL", "STATUS_HALFTIME", "STATUS_POSTPONED", "STATUS_CANCELED", "STATUS_SCHEDULED", "STATUS_FORFEIT")), c("FINAL", "IN_PROGRESS", "POSTPONED", "CANCELLED", "SCHEDULED", "UNKNOWN")))
stopifnot(week_one_start(as.Date(c("2025-11-05", "2025-11-03"))) == as.Date("2025-11-03"), week_one_start(as.Date("2025-11-09")) == as.Date("2025-11-03"))
stopifnot(identical(scoring_week(as.Date(c("2025-11-03", "2025-11-09", "2025-11-10")), as.Date("2025-11-03")), c(1L, 1L, 2L)))
# 05:30 UTC on Monday is 11:30 p.m. Sunday in Chicago.
stopifnot(chicago_date("2025-11-10 05:30:00") == as.Date("2025-11-09"))

fixture <- hoopr_fixture()
games <- hoopr_games(fixture$schedule, 2026)
stopifnot(!"500" %in% games$id, format(attr(games, "week_one")) == "2025-11-03")
stopifnot(identical(games$week[match(c("501", "503", "505"), games$id)], c(1L, 1L, 2L)))
stopifnot(identical(games$kind[match(c("506", "509", "507"), games$id)], c("CONFERENCE_TOURNAMENT", "REGULAR", "POSTSEASON")))
stopifnot(identical(division_one_teams(fixture$schedule), c("1", "2", "3")))
untimed <- fixture$schedule; untimed$time_valid[untimed$game_id == 505] <- "false"
schedule <- normalize_hoopr_schedule(untimed, 2026, "2025-11-10T12:00:00Z")
stopifnot(schedule$league == "NCAAM", schedule$weekOneStartsOn == "2025-11-03", length(schedule$games) == 9)
by_id <- setNames(schedule$games, vapply(schedule$games, function(g) g$id, ""))
stopifnot(is.null(by_id[["505"]]$kickoffAt), by_id[["505"]]$week == 2, by_id[["501"]]$status == "SCHEDULED", by_id[["504"]]$status == "POSTPONED", by_id[["506"]]$kind == "CONFERENCE_TOURNAMENT")
expect_error(function() hoopr_games(fixture$schedule[, -1], 2026), "missing required columns")

# Records for every participation case.
bundle <- list(data = list(mbb_player_box = fixture$box, mbb_schedule = fixture$schedule), season = 2026,
  sources = list(mbb_player_box = list(name = "mbb_player_box", url = sprintf(HOOPR_BOX_URL, 2026), sha256 = strrep("a", 64), updatedAt = "2025-11-10T12:00:00Z"),
    mbb_schedule = list(name = "mbb_schedule", url = sprintf(HOOPR_SCHEDULE_URL, 2026), sha256 = strrep("b", 64), updatedAt = "2025-11-10T12:00:00Z")))
inputs <- hoopr_week_inputs(bundle, 1, "release")
built <- build_hoopr_records(inputs$games, inputs$box, inputs$teams, 2026, "2025-11-10T12:00:00Z")
players <- setNames(built$records, vapply(built$records, function(r) r$player$id, ""))
stopifnot(identical(names(players), c("11", "12", "13", "21", "22", "31")))
rows <- function(id) setNames(players[[id]]$games, vapply(players[[id]]$games, function(g) g$game$id, ""))
part <- function(id) vapply(rows(id), function(g) g$participation, "")
stopifnot(identical(part("11"), c("501" = "PLAYED", "502" = "PLAYED", "504" = "GAME_NOT_PLAYED")))
stopifnot(rows("11")[["501"]]$minutes == 30, identical(rows("11")[["501"]]$stats, list(points = 20L, rebounds = 8L, assists = 4L, steals = 2L, blocks = 1L, turnovers = 3L)))
# D33 item 7: a flag or zero minutes is a zero-point game.
stopifnot(identical(part("12"), c("501" = "DID_NOT_PLAY", "502" = "DID_NOT_PLAY", "504" = "GAME_NOT_PLAYED")), players[["12"]]$player$position == "F")
stopifnot(rows("12")[["501"]]$didNotPlay, is.null(rows("12")[["501"]]$stats), is.null(rows("12")[["501"]]$minutes), rows("12")[["502"]]$minutes == 0)
# D33 item 8: no row in a final box score is no observation.
# D33 items 8 and 9: a rebound in zero minutes is a played game; no row is no observation.
stopifnot(identical(part("13"), c("501" = "PLAYED", "502" = "ABSENT", "504" = "GAME_NOT_PLAYED")), rows("13")[["501"]]$minutes == 0, rows("13")[["501"]]$stats$rebounds == 1)
stopifnot(identical(part("21"), c("501" = "PLAYED", "503" = "PLAYED")))
# Team 3 has no rows in final game 503, so its players stay unresolved there.
stopifnot(identical(part("31"), c("508" = "PLAYED", "504" = "GAME_NOT_PLAYED", "503" = "UNKNOWN")))
stopifnot(players[["22"]]$player$team == "3", identical(part("22"), part("31")))
stopifnot(rows("31")[["503"]]$game$finalObservedAt == "2025-11-10T12:00:00Z", is.null(rows("31")[["504"]]$game$finalObservedAt))
issues <- vapply(built$review, function(r) paste(r$playerId, r$issue), "")
stopifnot(length(issues) == 2, grepl("^14 No G, F or C", issues[1]), grepl("^22 Changed teams; rows for another team in 501", issues[2]))
stopifnot(identical(built$game_ids, c("501", "508", "502", "504", "503")))


# A final game missing from the release box file stays unresolved.
missing <- bundle; missing$data$mbb_player_box <- fixture$box[fixture$box$game_id != 503, ]
stopifnot(hoopr_week_inputs(missing, 1, "release")$games$status[hoopr_week_inputs(missing, 1, "release")$games$id == "503"] == "UNKNOWN")
# D33 item 10: once the season is over, a game that never finished is unplayed.
# A final game whose box score lacks a team stays unresolved.
part_of <- function(built, id) { g <- Filter(function(r) r$player$id == id, built$records)[[1]]$games; setNames(g, vapply(g, function(x) x$game$id, character(1))) }
mi <- hoopr_week_inputs(missing, 1, "release")
over <- build_hoopr_records(mi$games, mi$box, mi$teams, 2026, "2025-11-10T12:00:00Z", TRUE)
stopifnot(part_of(over, "21")[["503"]]$participation == "GAME_NOT_PLAYED", part_of(over, "21")[["503"]]$evidence$kind == "SEASON_ENDED")
during <- build_hoopr_records(mi$games, mi$box, mi$teams, 2026, "2025-11-10T12:00:00Z")
stopifnot(part_of(during, "21")[["503"]]$participation == "UNKNOWN")
stopifnot(part_of(build_hoopr_records(inputs$games, inputs$box, inputs$teams, 2026, "2025-11-10T12:00:00Z", TRUE), "31")[["503"]]$participation == "UNKNOWN")
stopifnot(is.finite(mi$last_tip))
bad <- bundle; bad$data$mbb_player_box$points[1] <- -1
expect_error(function() { i <- hoopr_week_inputs(bad, 1, "release"); build_hoopr_records(i$games, i$box, i$teams, 2026, "2025-11-10T12:00:00Z") }, "Invalid basketball statistics")
duplicate <- bundle; duplicate$data$mbb_player_box <- rbind(fixture$box, fixture$box[1, ])
expect_error(function() { i <- hoopr_week_inputs(duplicate, 1, "release"); build_hoopr_records(i$games, i$box, i$teams, 2026, "2025-11-10T12:00:00Z") }, "Duplicate player rows")

# The artifact: chunk hashes, the manifest and the import ID.
output <- tempfile("hoopr-artifact-")
artifact <- write_hoopr_artifact(bundle, 1, output, "release")
manifest <- jsonlite::fromJSON(file.path(output, "manifest.json"), simplifyVector = FALSE)
stopifnot(manifest$schemaVersion == "fpm-hoopr-v1", manifest$mode == "AUTOMATIC", manifest$week == 1, length(manifest$chunks) == 1, manifest$chunks[[1]]$rows == 6)
stopifnot(manifest$packages$hoopR == as.character(packageVersion("hoopR")), manifest$packages$R == as.character(getRversion()))
body <- readBin(file.path(output, "chunk-00.json"), "raw", file.size(file.path(output, "chunk-00.json")))
stopifnot(digest::digest(body, algo = "sha256", serialize = FALSE) == manifest$chunks[[1]]$sha256, length(body) == manifest$chunks[[1]]$bytes)
stopifnot(identical(rawToChar(body), json(list(records = unname(artifact$records)))))
preview <- jsonlite::fromJSON(file.path(output, "preview.json"), simplifyVector = FALSE)
stopifnot(preview$importId == artifact$id, length(preview$unresolved) == 2, length(preview$review) == 2)
unlink(output, recursive = TRUE)
cat("R hoopR importer checks passed.\n")
