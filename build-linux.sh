#!/usr/bin/env bash
# Builds Mies Hub for Linux (.deb). Run on the Lenovo: bash build-linux.sh
set -e
cd "$(dirname "$0")"
git pull
npm install --no-audit --no-fund
npx tauri build --bundles deb
DEB=$(ls src-tauri/target/release/bundle/deb/*.deb | head -n1)
echo
echo "Built: $DEB"
echo "Installing it..."
sudo apt install -y "./$DEB"
echo "Done. Open 'Mies Hub' from the app menu."
