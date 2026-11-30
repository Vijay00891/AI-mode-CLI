@echo off
rem Dedicated Chrome profile for AI Mode capture.
rem Do not launch this against your everyday Chrome profile.
rem First run: load the unpacked extension in this window, open the extension
rem options, and approve this profile. See README.md.
start "" "C:\Program Files\Google\Chrome\Application\chrome.exe" ^
  --user-data-dir="%USERPROFILE%\aimode-profile" ^
  --remote-debugging-port=9333 ^
  --no-first-run ^
  --no-default-browser-check ^
  --disable-background-timer-throttling ^
  --disable-renderer-backgrounding ^
  --disable-backgrounding-occluded-windows ^
  "http://127.0.0.1:8765/"
