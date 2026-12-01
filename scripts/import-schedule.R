if (dir.exists(".r-library")) .libPaths(c(normalizePath(".r-library"), .libPaths()))
source("scripts/schedule-importer.R")
lock <- jsonlite::fromJSON("renv.lock", simplifyVector = FALSE)
if (as.character(getRversion()) != lock$R$Version) stop("R version differs from renv.lock")
for (package in c("nflreadr", "jsonlite", "httr2")) if (as.character(packageVersion(package)) != lock$Packages[[package]]$Version) stop("Package version differs from renv.lock: ", package)
season <- suppressWarnings(as.integer(Sys.getenv("FPM_SEASON", as.character(nflreadr::most_recent_season()))))
if (is.na(season) || season < 2021 || season > 2100) stop("FPM_SEASON must identify an 18-week season")
base <- sub("/+$", "", Sys.getenv("FPM_IMPORT_URL")); token <- Sys.getenv("FPM_IMPORT_TOKEN")
if (!grepl("^https://", base) && !grepl("^http://(127\\.0\\.0\\.1|localhost):[0-9]+$", base)) stop("FPM_IMPORT_URL must use HTTPS or local loopback")
if (nchar(token) < 32) stop("Set the dedicated import credential")
request <- function(path, body = NULL) {
  req <- httr2::request(paste0(base, "/api/imports/schedule", path))
  req <- httr2::req_headers(req, Authorization = paste("Bearer", token))
  req <- httr2::req_options(req, followlocation = FALSE)
  req <- httr2::req_timeout(req, 120)
  if (!is.null(body)) req <- httr2::req_body_json(req, body, auto_unbox = TRUE, null = "null")
  response <- httr2::req_perform(req)
  if (httr2::resp_status(response) != 200) stop("Schedule endpoint did not accept the request")
  httr2::resp_body_json(response, simplifyVector = FALSE)
}
if (!isTRUE(request(paste0("/due?season=", season))$due)) {
  message("Schedule refresh is not due.")
} else {
  options(nflreadr.cache = "off", timeout = 120)
  games <- as.data.frame(nflreadr::load_schedules(season))
  # This is our successful fetch time, never an assertion about upstream update time.
  payload <- normalize_schedule(games, season, format(Sys.time(), "%Y-%m-%dT%H:%M:%SZ", tz = "UTC"))
  result <- request("", payload)
  message("Stored schedule ", result$id)
}
