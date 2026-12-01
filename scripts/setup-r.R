dir.create(".r-library", showWarnings = FALSE)
.libPaths(c(normalizePath(".r-library"), .libPaths()))
if (as.character(getRversion()) != "4.6.1") stop("Use R 4.6.1 to restore this tested lockfile")
if (!requireNamespace("renv", quietly = TRUE) || as.character(packageVersion("renv")) != "1.3.1") {
  current <- "https://cloud.r-project.org/src/contrib/renv_1.3.1.tar.gz"
  archive <- "https://cloud.r-project.org/src/contrib/Archive/renv/renv_1.3.1.tar.gz"
  path <- tempfile(fileext = ".tar.gz")
  ok <- tryCatch({ download.file(current, path, mode = "wb", quiet = TRUE); TRUE }, error = function(error) FALSE)
  if (!ok) download.file(archive, path, mode = "wb", quiet = TRUE)
  install.packages(path, repos = NULL, type = "source", lib = ".r-library")
}
if (as.character(packageVersion("renv")) != "1.3.1") stop("renv bootstrap version mismatch")
renv::restore(lockfile = "renv.lock", library = normalizePath(".r-library"), prompt = FALSE)
