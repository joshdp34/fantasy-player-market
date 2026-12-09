@echo off
rem Double-click: the simulated users trade now (market open) or place orders
rem for next week (market locked). See docs\SIMULATION.md.
title FPM simulated trades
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
echo Simulated users on the hosted site. This can take several minutes.
echo Keep this window open until it says it is done.
echo.
node --no-warnings scripts\run-ts.mjs scripts\simulate-trades.ts %*
echo.
pause
