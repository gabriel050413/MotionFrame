@echo off
REM MagicTouch - desinstalador Windows (feche o After Effects antes)
echo Parando o servidor de IA...
powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*mt_server.py*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }" >nul 2>&1
echo Removendo a extensao...
rmdir /s /q "%APPDATA%\Adobe\CEP\extensions\MagicTouch" 2>nul
rmdir /s /q "%APPDATA%\Adobe\CEP\extensions\MotionFrame" 2>nul
set /p APAGAR=Apagar tambem a pasta %USERPROFILE%\MagicTouch (outros, downloads, modelos de IA)? [s/N] 
if /i "%APAGAR%"=="s" rmdir /s /q "%USERPROFILE%\MagicTouch"
echo.
echo Pronto. A extensao foi removida do After Effects.
pause
