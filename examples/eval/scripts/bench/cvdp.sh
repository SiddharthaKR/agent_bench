#!/usr/bin/env bash
# Runs NVIDIA's CVDP benchmark on one Agent Bench model server, in one mode.
#   raw:     NVIDIA's non-agentic runner calls the model through scripts/bench/cvdp_factory.py.
#   harness: NVIDIA's agentic runner starts the agent-bench-cvdp Docker image (build it once with
#            scripts/bench/cvdp_agent/build.sh), which runs Agent Bench's agent loop on the problem.
# Each server and mode writes to its own folder (work_<server>-<mode>), so runs never overwrite each other.
# CVDP_DRY_RUN=1 prints the command instead of running it (used by the tests).
set -euo pipefail

usage="Usage: bash scripts/bench/cvdp.sh --server <name> [--mode raw|harness] [--dataset <jsonl>] [--id <problem>] [--root <cvdp dir>] [--output <dir>] [--limit <count>]"
SERVER=""
MODE="raw"
DATASET=""
PROBLEM_ID=""
ROOT=""
OUTPUT=""
LIMIT=""

while [ $# -gt 0 ]; do
	case "$1" in
		--server) SERVER="${2:-}"; shift 2;;
		--mode) MODE="${2:-}"; shift 2;;
		--dataset) DATASET="${2:-}"; shift 2;;
		--id) PROBLEM_ID="${2:-}"; shift 2;;
		--root) ROOT="${2:-}"; shift 2;;
		--output) OUTPUT="${2:-}"; shift 2;;
		--limit) LIMIT="${2:-}"; shift 2;;
		*) echo "Unknown option: $1. $usage"; exit 2;;
	esac
done

[ -n "$SERVER" ] || { echo "Give --server <name>. $usage"; exit 2; }
case "$MODE" in raw|harness) ;; *) echo "--mode must be raw or harness. $usage"; exit 2;; esac
if [ -n "$LIMIT" ]; then
	[[ "$LIMIT" =~ ^[0-9]+$ ]] && [ "$LIMIT" -ge 1 ] && [ "$LIMIT" -le 25 ] || { echo "--limit must be an integer from 1 to 25."; exit 2; }
fi

EVAL_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
REPO_ROOT="$(cd "$EVAL_ROOT/../.." && pwd)"
CVDP_ROOT="${ROOT:-${CVDP_ROOT:-${BENCH_ROOT:-$REPO_ROOT/external}/cvdp}}"
[ -d "$CVDP_ROOT" ] || CVDP_ROOT="$REPO_ROOT/external/cvdp"
[ -f "$CVDP_ROOT/run_benchmark.py" ] || { echo "CVDP benchmark not found at $CVDP_ROOT"; exit 2; }

# Default: the example subset that needs only open tools (Icarus, cocotb). Raw uses the non-agentic set,
# harness the agentic one, because the two runners expect different dataset shapes.
if [ -z "$DATASET" ]; then
	kind="nonagentic"
	[ "$MODE" = harness ] && kind="agentic"
	DATASET="$CVDP_ROOT/example_dataset/cvdp_v1.1.0_example_${kind}_code_generation_no_commercial.jsonl"
fi

case "$DATASET" in
	*_no_commercial*) ;;
	*_commercial*)
		echo "Skipping commercial CVDP subset ($DATASET): it needs commercial EDA simulators and licences."
		exit 0
		;;
esac

# The server's base URL, model, key, max tokens and timeout come from config.json (no JSON parsing in bash).
while IFS='=' read -r key value; do
	export "$key=$value"
done < <(node "$EVAL_ROOT/scripts/bench/server_env.mjs" "$SERVER")

OUT_DIR="${OUTPUT:-$REPO_ROOT/runs/bench/cvdp/work_${SERVER}-${MODE}}"
PYTHON_BIN="${PYTHON_BIN:-python3}"
command -v "$PYTHON_BIN" >/dev/null 2>&1 || PYTHON_BIN="python"

args=(-f "$DATASET" -l -p "$OUT_DIR")
if [ -n "$LIMIT" ] && [ -z "$PROBLEM_ID" ]; then
	SUBSET="$OUT_DIR/dashboard-dataset.jsonl"
	mkdir -p "$OUT_DIR"
	head -n "$LIMIT" "$DATASET" > "$SUBSET"
	DATASET="$SUBSET"
	args=(-f "$DATASET" -l -p "$OUT_DIR")
fi
if [ "$MODE" = raw ]; then
	args+=(-m "$CVDP_SERVER_MODEL" -c "$EVAL_ROOT/scripts/bench/cvdp_factory.py")
else
	# The agent container reads the same server settings from these variables.
	export CVDP_AGENT_ENV="CVDP_SERVER_BASE_URL,CVDP_SERVER_MODEL,CVDP_SERVER_API_KEY,CVDP_SERVER_MAX_TOKENS,CVDP_SERVER_TIMEOUT"
	args+=(-g agent-bench-cvdp)
fi
[ -n "$PROBLEM_ID" ] && args+=(-i "$PROBLEM_ID")

if [ "${CVDP_DRY_RUN:-}" = 1 ]; then
	echo "$PYTHON_BIN run_benchmark.py ${args[*]}"
	exit 0
fi
mkdir -p "$OUT_DIR"
cd "$CVDP_ROOT"
exec "$PYTHON_BIN" run_benchmark.py "${args[@]}"
