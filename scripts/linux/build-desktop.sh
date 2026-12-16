#!/usr/bin/env bash
# Agent Bench: build the Linux desktop app (AppImage and .deb) into dist-desktop/.
# Usage: bash scripts/linux/build-desktop.sh
# Japanese edition: bash scripts/linux/build-desktop.sh --japanese
# Run bash scripts/linux/setup.sh first (it installs the npm packages and builds the web UI).
# Use --check to only run the checks.
# Use --with-evals for a test build that also has the Evals tab (eval add-on and VerilogEval problems);
# its files are named Agent Bench-evals-<version>. The normal build, for sharing, leaves them out.
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT" || exit 1

if [ "${1:-}" = "--japanese" ]; then
	export AGENT_BENCH_UI_LANGUAGE=ja
	shift
fi
OUTPUT="dist-desktop"
if [ "${AGENT_BENCH_UI_LANGUAGE:-}" = "ja" ]; then OUTPUT="dist-desktop-ja"; fi

if [ "$(uname -s)" != "Linux" ]; then
	echo "This builds the Linux app and must run on Linux (this is $(uname -s))."
	exit 1
fi

REPORT="$(bash scripts/linux/setup.sh --check)"
echo "$REPORT"
if echo "$REPORT" | grep -q "Some required items are missing"; then
	echo
	echo "Fix the required items above first."
	exit 1
fi
if [ "${1:-}" = "--check" ]; then exit 0; fi
if [ ! -d node_modules ]; then
	echo "node_modules is missing: run 'bash scripts/linux/setup.sh' first."
	exit 1
fi

TARGET="desktop:dist"
if [ "${1:-}" = "--with-evals" ]; then
	if [ ! -d external/verilog-eval/dataset_spec-to-rtl ]; then
		echo "--with-evals needs the VerilogEval problems in external/verilog-eval/dataset_spec-to-rtl."
		echo "Clone them first:  git clone https://github.com/NVlabs/verilog-eval external/verilog-eval"
		exit 1
	fi
	TARGET="desktop:dist:evals"
fi

# desktop:dist builds the web UI and server bundle, then runs electron-builder with these flags.
npm run "$TARGET" -- --linux AppImage deb || { echo "Build failed."; exit 1; }

echo
echo "Built files:"
ls -1t "$OUTPUT"/*.AppImage "$OUTPUT"/*.deb 2>/dev/null | sed 's/^/  /'
APPIMAGE="$(ls -1t "$OUTPUT"/*.AppImage 2>/dev/null | head -n1)"
DEB="$(ls -1t "$OUTPUT"/*.deb 2>/dev/null | head -n1)"
if [ -n "$APPIMAGE" ]; then
	chmod +x "$APPIMAGE"
	echo
	echo "AppImage (now executable): $ROOT/$APPIMAGE"
	echo "  run it:            \"$ROOT/$APPIMAGE\"   (add --no-sandbox if it stops with a sandbox error)"
	echo "  add to app menu:   bash scripts/linux/install-desktop-entry.sh \"$ROOT/$APPIMAGE\""
fi
if [ -n "$DEB" ]; then
	echo
	echo ".deb install:  sudo apt install \"$ROOT/$DEB\""
fi
exit 0
