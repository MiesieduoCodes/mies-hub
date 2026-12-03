@echo off
title Mies Hub - build everything
cd /d "%~dp0"

echo === 1/4  Save + push to GitHub ===
git add -A
git commit -m "Mies Hub 0.2: new UI, browse files on every device, phone file server" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -m "Claude-Session: https://claude.ai/code/session_01Xqje7rKAvGce8oKkz4yJ7f"
git pull --rebase --autostash
git push

echo === 2/4  Windows app ===
call npm install --no-audit --no-fund || goto fail
call npx tauri build || goto fail
start "" "src-tauri\target\release\bundle\nsis"

echo === 3/4  Phone app packages ===
pushd mobile
call npm install --no-audit --no-fund || goto fail

echo === 4/4  Android APK on Expo's free cloud (log in if asked) ===
call npx --yes eas-cli@latest build --platform android --profile apk || goto fail
popd

echo.
echo DONE. Install the Windows setup that just opened, and open the Expo link above on your phone.
pause
exit /b 0

:fail
echo.
echo FAILED - screenshot this window and send it to Claude.
pause
exit /b 1
