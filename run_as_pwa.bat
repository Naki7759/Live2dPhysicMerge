@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "PORT=8080"
set "PY="

python --version >nul 2>&1
if not errorlevel 1 set "PY=python"
if not defined PY (
  py -3 --version >nul 2>&1
  if not errorlevel 1 set "PY=py -3"
)

if not defined PY (
  echo Python が見つからないため、index.html を直接開きます...
  start "" "%~dp0index.html"
  exit /b 0
)

%PY% -c "import http.server,webbrowser; exec('''for p in range(%PORT%,%PORT%+20):\n try:\n  s=http.server.ThreadingHTTPServer(('127.0.0.1',p),http.server.SimpleHTTPRequestHandler);break\n except OSError:pass\nelse: raise SystemExit('空きポートがありません')\nu=f'http://127.0.0.1:{s.server_address[1]}/'\nprint('起動完了:',u,'(ウィンドウを閉じると終了)',flush=True)\nwebbrowser.open(u)\ntry: s.serve_forever()\nexcept KeyboardInterrupt: pass''')"
if errorlevel 1 pause
