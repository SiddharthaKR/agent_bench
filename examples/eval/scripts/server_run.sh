#!/usr/bin/env bash
# Score VerilogEval on the office server. Run examples/eval/scripts/server_setup.sh once first.
# Run from the repository root; see docs/usage.md for every case.
set -uo pipefail

# ---- Defaults (override with arguments, see docs/usage.md) ----
SET="heldout"            # dev | heldout | all
WHAT="both"              # raw | harness | cheap | both  (both also prints the comparison)
REPEATS=3                # runs per problem; one run can swing by about 3 problems
SERVER="${SERVER:-office}"
SECONDS_PER_PROBLEM="${SECONDS_PER_PROBLEM:-}"
LIMIT=""                 # number of problems for a quick try, e.g. 3; empty = all
WORKFLOW=""              # harness only: e.g. workflows/fpga-fast.json; empty = plain agent
# --------------------------
# Usage: bash examples/eval/scripts/server_run.sh [dev|heldout|all] [raw|harness|cheap|both] [-r repeats] [-t seconds] [-n limit] [-w workflow]
[ $# -gt 0 ] && case "$1" in dev|heldout|all) SET="$1"; shift;; esac
[ $# -gt 0 ] && case "$1" in raw|harness|cheap|both) WHAT="$1"; shift;; esac
while [ $# -gt 0 ]; do
	case "$1" in
		-r) REPEATS="$2"; shift 2;;
		-t) SECONDS_PER_PROBLEM="$2"; shift 2;;
		-n) LIMIT="$2"; shift 2;;
		-w) WORKFLOW="$2"; shift 2;;
		*) echo "Unknown argument: $1. Usage: bash examples/eval/scripts/server_run.sh [dev|heldout|all] [raw|harness|cheap|both] [-r N] [-t S] [-n N] [-w file]"; exit 2;;
	esac
done
echo "Set: $SET, what: $WHAT, repeats: $REPEATS, server: $SERVER, seconds per problem: ${SECONDS_PER_PROBLEM:-server default}${LIMIT:+, first $LIMIT problems}${WORKFLOW:+, workflow $WORKFLOW}"

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$script_dir/../../.."
[ -f config.local.json ] || { echo "Run examples/eval/scripts/server_setup.sh first."; exit 2; }
compile="$(node --input-type=module -e 'import {loadConfig} from "./src/config.ts"; console.log((await loadConfig(".")).commands.compile?.[0] ?? "iverilog")')"
export PATH="$(dirname "$compile"):$PATH"

common=(-s "$SERVER" -r "$REPEATS")
[ -n "$SECONDS_PER_PROBLEM" ] && common+=(-t "$SECONDS_PER_PROBLEM")
[ -n "$LIMIT" ] && common+=(-n "$LIMIT")
stamp="$(date +%Y%m%d-%H%M%S)"
raw=""; harness=""; cheap=""

# The runners exit 1 when any problem fails; that is a result, not an error. Their last line is the run folder.
if [ "$WHAT" = raw ] || [ "$WHAT" = both ]; then
	echo "== Raw model, $SET"
	raw="$(bash examples/eval/scripts/verilog_eval_raw.sh "$SET" "${common[@]}" | tee /dev/stderr | tail -1)"
fi
if [ "$WHAT" = harness ] || [ "$WHAT" = both ]; then
	extra=(); [ -n "$WORKFLOW" ] && extra=(-w "$WORKFLOW")
	echo "== Harness, $SET"
	harness="$(bash examples/eval/scripts/verilog_eval.sh "$SET" "${common[@]}" "${extra[@]}" | tee /dev/stderr | tail -1)"
fi
if [ "$WHAT" = cheap ]; then
	cheap_args=(--verilog "$SET" --server "$SERVER" --mode cheap -r "$REPEATS")
	[ -n "$SECONDS_PER_PROBLEM" ] && cheap_args+=(-t "$SECONDS_PER_PROBLEM")
	[ -n "$LIMIT" ] && cheap_args+=(-n "$LIMIT")
	echo "== Cheap-first, $SET"
	cheap="$(node examples/eval/scripts/project_tasks.ts "${cheap_args[@]}" | tee /dev/stderr | tail -1)"
fi
case "$WHAT" in raw|harness|cheap|both) ;; *) echo "WHAT must be raw, harness, cheap or both"; exit 2;; esac

if [ -n "$raw" ] && [ -n "$harness" ]; then
	echo "== Comparison"
	if node "$script_dir/verilog_eval_report.mjs" --compare "$harness" "$raw" | tee "runs/compare-$SET-$stamp.txt"; then
		echo "Saved to runs/compare-$SET-$stamp.txt"
	else
		exit $?
	fi
else
	echo "Run folder: ${raw:-${harness:-$cheap}}"
	echo "Compare later with: node examples/eval/scripts/verilog_eval_report.mjs --compare <harness folder> <raw folder>"
fi
