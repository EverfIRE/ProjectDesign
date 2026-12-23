@echo off
powershell.exe -NoProfile -File "%~dp0Setup.ps1" -SetDefaults -WaitForDesktop
if errorlevel 1 (pause & exit /b 1)
start "" "%ProgramFiles%\Forma3D\Forma3D.exe"
