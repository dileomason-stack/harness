#!/bin/zsh
# The menu bar dot (menubar/HarnessBar.swift): lights up when something needs you.
#   ./menubar.sh on    build it, start it now and at every login
#   ./menubar.sh off   stop it and don't start it at login
set -e
cd "$(dirname "$0")"
LABEL=com.harness.menubar
PLIST=~/Library/LaunchAgents/$LABEL.plist
APP="$PWD/menubar/build/HarnessBar.app"
TARGET="gui/$(id -u)"

case "${1:-on}" in
  on)
    mkdir -p "$APP/Contents/MacOS"
    swiftc -O menubar/HarnessBar.swift -o "$APP/Contents/MacOS/HarnessBar"
    cat > "$APP/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>$LABEL</string>
  <key>CFBundleName</key><string>HarnessBar</string>
  <key>CFBundleExecutable</key><string>HarnessBar</string>
  <key>LSUIElement</key><true/>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict></plist>
EOF
    mkdir -p ~/Library/LaunchAgents
    cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>$APP/Contents/MacOS/HarnessBar</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
</dict></plist>
EOF
    launchctl bootout "$TARGET/$LABEL" 2>/dev/null || true
    for _ in {1..20}; do pgrep -qf "$APP/Contents/MacOS/HarnessBar" || break; sleep 0.25; done  # let the old one exit
    launchctl bootstrap "$TARGET" "$PLIST"
    echo "Menu bar dot is ON (top right of your screen)."
    ;;
  off)
    launchctl bootout "$TARGET/$LABEL" 2>/dev/null || true
    rm -f "$PLIST"
    echo "Menu bar dot is OFF."
    ;;
  *) echo "Usage: ./menubar.sh on | off"; exit 1 ;;
esac
