#!/usr/bin/env bash
# One-time setup of the office server for VerilogEval scoring. Runs no model.
# Edit the values below, then run from the repository root:  bash examples/eval/scripts/server_setup.sh
# After this, start runs with examples/eval/scripts/server_run.sh.
set -euo pipefail

# ---- Values to change ----
SERVER="${SERVER:-office}"
MODEL_ID="${MODEL_ID:-SET-THE-LM-STUDIO-MODEL-ID}"      # exact model ID LM Studio shows
BASE_URL="${BASE_URL:-http://127.0.0.1:1234/v1}"         # LM Studio OpenAI-compatible URL
IVERILOG="/usr/bin/iverilog"
VVP="/usr/bin/vvp"
# --------------------------

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$script_dir/../../.."
[ "$MODEL_ID" = "SET-THE-LM-STUDIO-MODEL-ID" ] && { echo "Set MODEL_ID at the top of $0 first."; exit 2; }

echo "== Checking tools"
node -e 'const [a,b]=process.versions.node.split(".").map(Number); if (a<22||(a===22&&b<19)) {console.error("Node 22.19 or newer needed, found "+process.versions.node); process.exit(2)}'
[ -x "$IVERILOG" ] || { echo "iverilog not found at $IVERILOG"; exit 2; }
[ -x "$VVP" ] || { echo "vvp not found at $VVP"; exit 2; }
curl -sf "$BASE_URL/models" > /dev/null || { echo "No model server at $BASE_URL; start LM Studio and load the model."; exit 2; }

echo "== Installing dependencies"
npm install --no-audit --no-fund

echo "== Writing config.local.json"
node --input-type=module - "$SERVER" "$BASE_URL" "$MODEL_ID" "$IVERILOG" "$VVP" <<'NODE'
import fs from "node:fs";
const [server, baseUrl, model, compile, simulate] = process.argv.slice(2);
const file = "config.local.json";
const local = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
local.servers ??= {};
local.servers[server] = { ...local.servers[server], baseUrl, model };
local.commands = { ...local.commands, compile: [compile, "-g2012", "-o", "{out}", "{files}"], simulate: [simulate, "{out}"] };
fs.writeFileSync(file, JSON.stringify(local, null, "\t") + "\n");
NODE

echo "== Fetching VerilogEval (pinned)"
[ -d external/verilog-eval/.git ] || git clone https://github.com/NVlabs/verilog-eval external/verilog-eval
git -C external/verilog-eval checkout -q c498220d0a52248f8e3fdffe279075215bde2da6
node "$script_dir/verilog_eval_report.mjs" --write-split

echo "== Checking the judge with the reference solutions (no model calls)"
PATH="$(dirname "$IVERILOG"):$(dirname "$VVP"):$PATH" node "$script_dir/verilog_eval_raw.mjs" --check-references
echo "Setup done. Next: edit and run examples/eval/scripts/server_run.sh"
