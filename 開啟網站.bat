@echo off
chcp 65001 >nul
cd /d "%~dp0"
start "" cmd /c "timeout /t 5 >nul & start http://localhost:8050"
python app.py
pause
