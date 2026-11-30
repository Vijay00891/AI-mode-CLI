@echo off
setlocal
node "%~dp0tools\aimode.mjs" %*
exit /b %ERRORLEVEL%
