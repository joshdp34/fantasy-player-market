if (dir.exists(".r-library")) .libPaths(c(normalizePath(".r-library"), .libPaths()))
source("scripts/hoopr-importer.R")
args <- commandArgs(trailingOnly = TRUE)
option <- function(name, default = NULL) {
  index <- match(name, args)
  if (is.na(index)) return(default)
  if (index == length(args) || startsWith(args[index + 1], "--")) stop("Missing value for ", name)
  args[index + 1]
}
for (package in HOOPR_PACKAGES) if (!requireNamespace(package, quietly = TRUE)) stop("Install locked R dependencies first: ", package)
lock <- jsonlite::fromJSON("renv.lock", simplifyVector = FALSE)
if (as.character(getRversion()) != lock$R$Version) stop("R version differs from renv.lock")
for (package in HOOPR_PACKAGES) if (as.character(packageVersion(package)) != lock$Packages[[package]]$Version) stop("Package version differs from renv.lock: ", package)
existing <- option("--artifact")
if (!is.null(existing)) {
  manifest <- jsonlite::fromJSON(file.path(existing, "manifest.json"), simplifyVector = FALSE)
  identity <- sha(paste(c(manifest$schemaVersion, manifest$mode, manifest$season, manifest$week, unlist(manifest$expectedGameIds), vapply(manifest$chunks, function(chunk) chunk$sha256, character(1))), collapse = "\n"))
  if (!"--upload" %in% args) stop("--artifact is for retrying uploads; include --upload")
  upload_artifact(list(manifest = manifest, id = identity, output = existing))
  quit(status = 0)
}
# hoopR numbers a season by the year it ends: 2027 is the 2026-27 season.
season <- as.integer(option("--season", as.character(hoopR::most_recent_mbb_season())))
if (is.na(season) || season < 2003 || season > 2100) stop("Invalid season")
bundle <- load_hoopr_sources(season, cached = "--cached" %in% args, cache_dir = option("--cache-dir", ".data-cache"))
games <- hoopr_games(bundle$data$mbb_schedule, season)
today <- as.Date(format(Sys.time(), "%Y-%m-%d", tz = "America/Chicago"))
if ("--recent" %in% args) {
  # The latest week that has started.
  started <- games$week[as.Date(games$date) <= today]
  if (!length(started)) { message("No weeks have started."); quit(status = 0) }
  weeks <- max(started)
} else {
  weeks <- as.integer(strsplit(option("--week", ""), ",", fixed = TRUE)[[1]])
}
if (!length(weeks) || any(is.na(weeks) | weeks < 1 | weeks > 30)) stop("Provide --week 1..30 (comma-separated) or --recent")
for (week in weeks) {
  # Release files arrive the morning after a game day. Weeks that ended before
  # yesterday read them; the current week reads ESPN directly.
  last_day <- max(as.Date(games$date[games$week == week]))
  source <- option("--source", if (last_day >= today - 1) "live" else "release")
  if (!source %in% c("live", "release")) stop("--source must be live or release")
  output <- option("--out", file.path("artifacts", sprintf("hoopr-%d-%02d", season, week)))
  if (length(weeks) > 1 && !is.null(option("--out"))) output <- file.path(output, sprintf("week-%02d", week))
  artifact <- write_hoopr_artifact(bundle, week, output, source)
  if ("--upload" %in% args) upload_artifact(artifact)
}
