@echo off
rem Copies one thing for the Sarvam website to the clipboard.
rem Double-click for a menu, or run "Copy-for-Admissions.bat 4" to copy item 4 directly.
title Copy for Sarvam (Admissions)
cd /d "%~dp0admissions"
if not "%~1"=="" (powershell -NoProfile -ExecutionPolicy Bypass -File copy.ps1 %~1 & exit /b 0)

:menu
cls
echo.
echo   COPY FOR SARVAM - ADMISSIONS AGENT
echo   Press a number, then Enter. Then go to the Sarvam website and press Ctrl+V.
echo.
echo     1  Agent instructions      (agent: Instructions box)
echo     2  Greeting text           (agent: Variables, opening_line default)
echo     3  Tool description        (Tools, admissions_action: Description)
echo     4  Tool URL                (Tools, admissions_action: URL)
echo     5  Password                (Tools, admissions_action: Bearer token secret)
echo.
echo     0  Close
echo.
set "pick="
set /p pick="  Your choice: "
if not defined pick exit /b 0
if "%pick%"=="0" exit /b 0
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File copy.ps1 %pick%
echo.
pause
goto menu
