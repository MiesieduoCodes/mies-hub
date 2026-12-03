@echo off
title Mies Hub - build everything
cd /d "%~dp0"

echo === 1/4  Cloud build setup ===
if exist build.yml (
  if not exist .github\workflows mkdir .github\workflows
  move /y build.yml .github\workflows\build.yml >nul
)

echo === 2/4  Phone app packages ===
pushd mobile
call npm install --no-audit --no-fund || goto fail
call npx expo install expo-sharing expo-secure-store expo-file-system expo-build-properties || goto fail
popd

echo === 3/4  Push to GitHub (starts Linux + Android builds in the cloud) ===
git add -A
git commit -m "Pairing, phone app in mobile/, cloud builds" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -m "Claude-Session: https://claude.ai/code/session_01Xqje7rKAvGce8oKkz4yJ7f"
git pull --rebase --autostash
git push || goto fail

echo === 4/4  Windows build on this PC ===
call npm install --no-audit --no-fund || goto fail
call npx tauri build || goto fail

echo.
echo DONE. Windows installers are opening now.
echo Linux + Android: github.com/MiesieduoCodes/mies-hub/actions  (about 15 min)
start "" "src-tauri\target\release\bundle"
start "" "https://github.com/MiesieduoCodes/mies-hub/actions"
pause
exit /b 0

:fail
echo.
echo FAILED - screenshot this window and send it to Claude.
pause
exit /b 1
