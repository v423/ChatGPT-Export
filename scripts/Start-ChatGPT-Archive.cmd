@echo off
setlocal
pushd "%~dp0" || exit /b 1
set "HOST=127.0.0.1"
echo Open the URL below in your browser. Keep this window open while using the reader.
".\node.exe" ".\server\index.js"
set "reader_exit=%ERRORLEVEL%"
popd
if not "%reader_exit%"=="0" pause
exit /b %reader_exit%
