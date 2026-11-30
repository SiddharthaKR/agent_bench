#!/usr/bin/env bash
# Agent Bench: put an AppImage in the app menu (no root needed).
# Usage: bash scripts/linux/install-desktop-entry.sh [path/to/Agent-Bench.AppImage]
#        bash scripts/linux/install-desktop-entry.sh --remove
# The menu entry starts the AppImage with --no-sandbox: an AppImage cannot carry the setuid
# chrome-sandbox helper that Electron needs, and Ubuntu 24.04 blocks the fallback. The .deb sets
# the helper up properly, so the .deb needs no flag.
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DATA="${XDG_DATA_HOME:-$HOME/.local/share}"
ENTRY="$DATA/applications/agent-bench.desktop"
ICON="$DATA/icons/agent-bench.png"

refresh() {
	if command -v update-desktop-database >/dev/null 2>&1; then update-desktop-database "$DATA/applications" 2>/dev/null; fi
	return 0
}

if [ "${1:-}" = "--remove" ]; then
	rm -f "$ENTRY" "$ICON"
	refresh
	echo "Removed $ENTRY and $ICON"
	exit 0
fi

APPIMAGE="${1:-}"
if [ -z "$APPIMAGE" ]; then
	APPIMAGE="$(ls -1t "$ROOT"/dist-desktop/*.AppImage 2>/dev/null | head -n1)"
fi
if [ -z "$APPIMAGE" ] || [ ! -f "$APPIMAGE" ]; then
	echo "No AppImage found. Pass its path, or build it: bash scripts/linux/build-desktop.sh"
	exit 1
fi
APPIMAGE="$(cd "$(dirname "$APPIMAGE")" && pwd)/$(basename "$APPIMAGE")"
chmod +x "$APPIMAGE"

mkdir -p "$DATA/applications" "$DATA/icons"
cp "$ROOT/desktop/icon.png" "$ICON" || { echo "Could not copy the icon."; exit 1; }
cat > "$ENTRY" <<DESKTOP
[Desktop Entry]
Type=Application
Name=Agent Bench
Comment=Local-model agent harness for hardware coding
Exec="$APPIMAGE" --no-sandbox %U
Icon=$ICON
Terminal=false
Categories=Development;
StartupWMClass=Agent Bench
DESKTOP
refresh
echo "Added $ENTRY"
echo "Agent Bench is now in the app menu. Undo with: bash scripts/linux/install-desktop-entry.sh --remove"
exit 0
