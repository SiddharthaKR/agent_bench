#!/usr/bin/env bash
# Agent Bench: check this Linux machine and prepare it (npm ci + web build).
# Usage: bash scripts/linux/setup.sh [--check]
#   --check   only report; install and build nothing. Safe to run any time.
# Idempotent: running it again is fine.

CHECK=0
for arg in "$@"; do
	case "$arg" in
		--check) CHECK=1 ;;
		-h|--help) sed -n '2,5p' "$0"; exit 0 ;;
		*) echo "Unknown option: $arg (use --check)"; exit 2 ;;
	esac
done

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
REQUIRED_FAIL=0
APT_PKGS=()
DNF_PKGS=()

ok()    { printf '  [ok]      %s\n' "$*"; }
warn()  { printf '  [missing] %s\n' "$*"; }
info()  { printf '            %s\n' "$*"; }
head1() { printf '\n%s\n' "$*"; }
have()  { local p; p=$(command -v "$1" 2>/dev/null) || return 1; case "$p" in /mnt/[a-z]/*) return 1 ;; esac; }  # under WSL, Windows programs on /mnt/c do not count

# required <label> <command> <apt-package> <dnf-package>
required() {
	if have "$2"; then
		ok "$1 ($(command -v "$2"))"
	else
		warn "$1 (needed)"; REQUIRED_FAIL=1; APT_PKGS+=("$3"); DNF_PKGS+=("$4")
	fi
}

# optional <label> <command> <what it enables> <install hint>
optional() {
	if have "$2"; then
		ok "$1"
	else
		warn "$1 : $3"
		[ -n "$4" ] && info "install: $4"
	fi
}

# lib_present <soname-prefix>: true when the loader knows the shared library
lib_present() {
	if have ldconfig && ldconfig -p 2>/dev/null | grep -q "$1"; then return 0; fi
	ls /usr/lib/x86_64-linux-gnu/"$1"* /usr/lib64/"$1"* /usr/lib/"$1"* >/dev/null 2>&1
}

# lib_check <label> <soname-prefix> <apt-package> <dnf-package>
lib_check() {
	if lib_present "$2"; then
		ok "$1"
	else
		warn "$1 (needed by the desktop app)"; APT_PKGS+=("$3"); DNF_PKGS+=("$4")
	fi
}

if [ "$CHECK" = 1 ]; then MODE="check only"; else MODE="check, then install and build"; fi
echo "Agent Bench Linux setup ($MODE)"
echo "Repository: $ROOT"

head1 "1. Build basics"
NODE_MIN="22.19.0"
if [ -f "$ROOT/package.json" ] && have node; then
	FROM_PKG="$(node -e 'try{console.log((JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).engines||{}).node||"")}catch(e){}' "$ROOT/package.json" 2>/dev/null | sed 's/[^0-9.]//g')"
	[ -n "$FROM_PKG" ] && NODE_MIN="$FROM_PKG"
fi
NODE_HINT="install Node 22 LTS or newer: https://nodejs.org/ or your nvm / NodeSource setup"
if have node; then
	NODE_V="$(node -v | sed 's/^v//')"
	if [ "$(printf '%s\n%s\n' "$NODE_MIN" "$NODE_V" | sort -V | head -n1)" = "$NODE_MIN" ]; then
		ok "node $NODE_V (needs $NODE_MIN or newer)"
	else
		warn "node $NODE_V is older than $NODE_MIN"; REQUIRED_FAIL=1
		info "$NODE_HINT"
	fi
else
	warn "node (needs $NODE_MIN or newer)"; REQUIRED_FAIL=1
	info "$NODE_HINT"
fi
required "npm" npm npm npm
required "python3 (node-pty build)" python3 python3 python3
required "make (node-pty build)" make make make
required "g++ (node-pty build)" g++ g++ gcc-c++

head1 "2. Desktop app (AppImage / .deb)"
lib_check "libfuse2 (runs an AppImage; otherwise use --appimage-extract-and-run)" libfuse.so.2 libfuse2 fuse-libs
lib_check "libnss3" libnss3.so libnss3 nss
lib_check "libatk-bridge2.0" libatk-bridge-2.0.so.0 libatk-bridge2.0-0 at-spi2-atk
lib_check "libgtk-3" libgtk-3.so.0 libgtk-3-0 gtk3
lib_check "libgbm" libgbm.so.1 libgbm1 mesa-libgbm
lib_check "libasound (alsa)" libasound.so.2 libasound2 alsa-lib
HAS_DISPLAY=0
if [ -n "${DISPLAY:-}" ] || [ -n "${WAYLAND_DISPLAY:-}" ]; then
	ok "display found (DISPLAY=${DISPLAY:-} WAYLAND_DISPLAY=${WAYLAND_DISPLAY:-})"
	HAS_DISPLAY=1
else
	warn "no display (DISPLAY and WAYLAND_DISPLAY are empty): headless server"
	info "use the browser version: on the server run: npm run app -- --folder <project>"
	info "on your PC run: ssh -L 4600:127.0.0.1:4600 <user>@<server>   then open http://localhost:4600"
	info "or run the desktop app over: ssh -X <user>@<server>   (slow but works)"
fi
info "If the AppImage stops with a sandbox error, start it with --no-sandbox (see docs/HOWTO.md)."

head1 "3. Tools Agent Bench uses (all optional)"
optional "iverilog / vvp" iverilog "compile and simulate Verilog (the main check)" "sudo apt install iverilog   |   sudo dnf install iverilog"
if have iverilog && ! have vvp; then warn "vvp : comes with iverilog; simulation will not run without it"; fi
optional "verilator" verilator "fast lint of Verilog / SystemVerilog (the desktop app bundles one)" "sudo apt install verilator   |   sudo dnf install verilator"
optional "ripgrep" rg "optional acceleration of project text searches (the desktop app bundles one)" "sudo apt install ripgrep   |   sudo dnf install ripgrep"
optional "yosys" yosys "synthesis checks" "sudo apt install yosys   |   sudo dnf install yosys"
if have vivado; then
	ok "vivado ($(command -v vivado))"
else
	SETTINGS=""
	for f in /tools/Xilinx/*/Vivado/settings64.sh /opt/Xilinx/*/Vivado/settings64.sh /opt/xilinx/*/Vivado/settings64.sh; do
		[ -f "$f" ] && SETTINGS="$f"
	done
	if [ -n "$SETTINGS" ]; then
		ok "vivado installed but not on PATH"
		info "add to ~/.bashrc:  source $SETTINGS"
		info "(the desktop app also looks in /tools/Xilinx and /opt/Xilinx by itself)"
	else
		warn "vivado : Vivado and Vitis projects (FPGA flows)"
		info "install from AMD under /tools/Xilinx, then: source /tools/Xilinx/<version>/Vivado/settings64.sh"
	fi
fi
optional "gtkwave" gtkwave "the Open in GTKWave button" "sudo apt install gtkwave   |   sudo dnf install gtkwave"
optional "wireshark" wireshark "the Open in Wireshark button" "sudo apt install wireshark   |   sudo dnf install wireshark"
optional "tshark" tshark "reading packet captures in the network workflows" "sudo apt install tshark   |   sudo dnf install wireshark-cli"
optional "tcpdump" tcpdump "packet capture on a host" "sudo apt install tcpdump   |   sudo dnf install tcpdump"
optional "iperf3" iperf3 "bandwidth tests" "sudo apt install iperf3   |   sudo dnf install iperf3"
optional "sockperf" sockperf "latency tests" "sudo apt install sockperf   |   sudo dnf install sockperf"
if have tmux; then
	ok "tmux"
elif have screen; then
	ok "screen (tmux is preferred)"
else
	warn "tmux or screen : long-running remote commands"
	info "install: sudo apt install tmux   |   sudo dnf install tmux"
fi
optional "ssh" ssh "remote hosts (host_run)" "sudo apt install openssh-client   |   sudo dnf install openssh-clients"
optional "copilot (GitHub Copilot CLI)" copilot "cloud help with redaction (cloud.provider = copilot-cli)" "see the GitHub Copilot CLI docs, then sign in"
if have ollama; then
	ok "ollama"
elif have curl && curl -fsS -m 2 http://127.0.0.1:1234/v1/models >/dev/null 2>&1; then
	ok "LM Studio answering on http://127.0.0.1:1234"
else
	warn "a local model server : ollama, or an LM Studio URL in config.local.json"
	info "install ollama: https://ollama.com/download   |   or point config.local.json at an LM Studio URL"
fi

head1 "Summary"
if [ "${#APT_PKGS[@]}" -gt 0 ]; then
	echo "  Install the missing packages:"
	echo "    Ubuntu/Debian: sudo apt install ${APT_PKGS[*]}"
	echo "    RHEL/Rocky:    sudo dnf install ${DNF_PKGS[*]}"
fi
if [ "$REQUIRED_FAIL" = 1 ]; then
	echo "  Some required items are missing (above). Fix them, then run this script again."
else
	echo "  All required items are present."
fi

if [ "$CHECK" = 1 ]; then
	echo "  --check: nothing was installed or built."
	exit 0
fi
if [ "$REQUIRED_FAIL" = 1 ]; then exit 1; fi

head1 "4. Install and build"
cd "$ROOT" || exit 1
npm ci || { echo "npm ci failed"; exit 1; }
npm --prefix web ci || { echo "npm --prefix web ci failed"; exit 1; }
npm run web:build || { echo "web build failed"; exit 1; }

head1 "Next"
echo "  Browser version:  npm run app -- --folder <project>      then open http://localhost:4600"
echo "  Over ssh tunnel:  ssh -L 4600:127.0.0.1:4600 <user>@<server>   (run on your PC)"
echo "  Desktop app:      bash scripts/linux/build-desktop.sh"
if [ "$HAS_DISPLAY" = 0 ]; then echo "  (no display here: use the browser version, or build the desktop app for a machine with a screen)"; fi
exit 0
