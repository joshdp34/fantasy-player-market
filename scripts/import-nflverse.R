if (dir.exists(".r-library")) .libPaths(c(normalizePath(".r-library"), .libPaths()))
source("scripts/nflverse-importer.R")
args <- commandArgs(trailingOnly = TRUE)
option <- function(name, default = NULL) {
  index <- match(name, args)
  if (is.na(index)) return(default)
  if (index == length(args) || startsWith(args[index + 1], "--")) stop("Missing value for ", name)
  args[index + 1]
}
for (package in c("nflreadr", "nflfastR", "jsonlite", "digest", "httr2")) if (!requireNamespace(package, quietly = TRUE)) stop("Install locked R dependencies first: ", package)
lock <- jsonlite::fromJSON("renv.lock", simplifyVector = FALSE)
if (as.character(getRversion()) != lock$R$Version) stop("R version differs from renv.lock")
for (package in c("nflreadr", "nflfastR", "jsonlite", "digest", "httr2")) if (as.character(packageVersion(package)) != lock$Packages[[package]]$Version) stop("Package version differs from renv.lock: ", package)
existing <- option("--artifact")
if (!is.null(existing)) {
  manifest <- jsonlite::fromJSON(file.path(existing, "manifest.json"), simplifyVector = FALSE)
  identity <- sha(paste(c(manifest$schemaVersion, manifest$mode, manifest$season, manifest$week, unlist(manifest$expectedGameIds), vapply(manifest$chunks, function(chunk) chunk$sha256, character(1))), collapse = "\n"))
  if (!"--upload" %in% args) stop("--artifact is for retrying uploads; include --upload")
  upload_artifact(list(manifest = manifest, id = identity, output = existing), option("--approved-import"))
} else {
  season <- as.integer(option("--season", as.character(nflreadr::most_recent_season())))
  if (is.na(season) || season < 1999 || season > 2100) stop("Invalid season")
  bundle <- load_sources(season, cached = "--cached" %in% args)
  weeks <- as.integer(option("--week", "0"))
  if ("--recent" %in% args) {
    games <- bundle$data$games
    eligible <- games$game_type == "REG" & as.Date(games$gameday) <= as.Date(Sys.time(), tz = "America/New_York")
    weeks <- tail(sort(unique(games$week[eligible])), 2)
    if (!length(weeks)) { message("No regular-season weeks have started."); quit(status = 0) }
  }
  if (any(is.na(weeks) | weeks < 1 | weeks > 18)) stop("Provide --week 1..18 or --recent")
  for (week in weeks) {
    output <- option("--out", file.path("artifacts", sprintf("import-%d-%02d", season, week)))
    artifact <- write_artifact(bundle, season, week, output, option("--manual-csv"))
    if ("--upload" %in% args) upload_artifact(artifact, option("--approved-import"))
  }
}
