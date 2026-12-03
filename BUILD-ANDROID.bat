@echo off
title Mies Phone - Android APK (Expo cloud)
cd /d "%~dp0"

echo === Sharing the Linux build script with the Lenovo ===
git add build-linux.sh BUILD-ANDROID.bat
git commit -m "Linux and Android build scripts" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -m "Claude-Session: https://claude.ai/code/session_01Xqje7rKAvGce8oKkz4yJ7f"
git push

echo.
echo === Building the Android APK on Expo's free cloud ===
echo If it asks you to log in, use your Expo account.
cd mobile
call npx --yes eas-cli@latest build --platform android --profile apk || goto fail

echo.
echo DONE. Open the link above on your phone to install the APK.
pause
exit /b 0

:fail
echo.
echo FAILED - screenshot this window and send it to Claude.
pause
exit /b 1
