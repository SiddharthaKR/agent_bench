#!/usr/bin/env bash
# Agent Bench: build the Linux desktop app (AppImage and .deb) into dist-desktop/.
# Usage: bash scripts/linux/build-desktop.sh
# Japanese edition: bash scripts/linux/build-desktop.sh --japanese
# Run bash scripts/linux/setup.sh once first; afterwards this reinstalls npm packages itself when package-lock.json changes.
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
# Install packages when they are missing or older than the lockfile (for example after a pull that added one).
# npm writes node_modules/.package-lock.json on every install, so a newer package-lock.json means a stale install.
install_if_stale() {
	local dir="$1"
	if [ -f "$dir/node_modules/.package-lock.json" ] && [ ! "$dir/package-lock.json" -nt "$dir/node_modules/.package-lock.json" ]; then return 0; fi
	echo "Installing npm packages in $dir (missing or older than package-lock.json)..."
	npm --prefix "$dir" ci || { echo "npm ci failed in $dir."; exit 1; }
}
install_if_stale .
install_if_stale web

# The Japanese edition needs CJK fonts to show Japanese text; install them once if missing.
if [ "${AGENT_BENCH_UI_LANGUAGE:-}" = "ja" ] && ! fc-list :lang=ja 2>/dev/null | grep -q .; then
	echo "Installing Japanese fonts (fonts-noto-cjk)..."
	if command -v apt-get >/dev/null 2>&1; then
		sudo apt-get install -y fonts-noto-cjk || echo "Could not install fonts-noto-cjk; Japanese text may show as boxes."
	elif command -v dnf >/dev/null 2>&1; then
		sudo dnf install -y google-noto-sans-cjk-fonts || echo "Could not install Noto CJK fonts; Japanese text may show as boxes."
	else
		echo "Install a Japanese font (Noto CJK) with your package manager; Japanese text may show as boxes."
	fi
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
# Last, so it is not missed: the optional tools this build could not include (scripts/fetch-tools.mjs).
if [ -f vendor/tools/linux.missing.txt ]; then echo; cat vendor/tools/linux.missing.txt; fi
exit 0
