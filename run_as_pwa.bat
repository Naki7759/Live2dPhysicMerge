@echo off
set PORT=8080
echo Starting local server on http://localhost:%PORT%...
echo (Optional) Open Chrome and click the 'Install' icon in the address bar for PWA.
start "" "http://localhost:%PORT%"
python -m http.server %PORT%
