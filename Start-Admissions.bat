@echo off
title Admissions Agent
cd /d "%~dp0admissions"
set "PATH=%PATH%;%ProgramFiles%\nodejs;%ProgramFiles(x86)%\cloudflared;%ProgramFiles%\cloudflared"

echo.
echo   Starting the admissions agent...
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo   Installing Node.js, a free tool the agent needs. If Windows asks, click Yes.
  winget install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements
  where node >nul 2>nul || (echo. & echo   Node.js didn't install. Get it from https://nodejs.org, then double-click Start-Admissions.bat again. & pause & exit /b 1)
)

where cloudflared >nul 2>nul
if errorlevel 1 (
  echo   Installing cloudflared, a free tool that connects the agent to the phone line. If Windows asks, click Yes.
  winget install -e --id Cloudflare.cloudflared --accept-source-agreements --accept-package-agreements
  where cloudflared >nul 2>nul || (echo. & echo   cloudflared didn't install. Close this window and double-click Start-Admissions.bat again. & pause & exit /b 1)
)

rem If an older copy of the agent is still running in the background, stop it first.
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /r /c:":3720 .*LISTENING"') do (
  echo   Stopping an older copy of the agent that was still running...
  taskkill /F /PID %%p >nul 2>nul
)
taskkill /F /IM cloudflared.exe >nul 2>nul
timeout /t 2 /nobreak >nul

if not exist .env (
  node setup.js || (pause & exit /b 1)
  echo.
  echo   Next: open Copy-for-Admissions.bat to copy each thing into the Sarvam website.
  echo.
)

node start.js
pause
