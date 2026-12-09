@echo off
rem Double-click after a week's games end: uploads that week's NFL or basketball
rem statistics to the hosted site and lists what is left to do there.
rem See docs\WEEKLY_UPDATE.md.
title FPM weekly update
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Install it, then run this again.
  echo.
  pause
  exit /b 1
)
if not exist "node_modules\wrangler" (
  echo Packages are not installed. Run "npm ci" in this folder first.
  echo.
  pause
  exit /b 1
)
powershell -NoProfile -ExecutionPolicy Bypass -File "scripts\weekly-update.ps1" %*
echo.
pause
