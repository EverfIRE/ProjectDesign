@echo off
powershell.exe -NoProfile -File "%~dp0Setup.ps1" -DesktopOnly -SetDefaults -StartDesktop
if errorlevel 1 (pause & exit /b 1)
