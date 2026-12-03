#!/usr/bin/env bash
set -euo pipefail

usage="Usage: bash examples/eval/scripts/ross_grid.sh -s <server> [-m <model id>] [-t <seconds>] [-r <repeats>] [-n <limit>] [--task <project/id>]... --workflow <id> --workflow-ross <id>"
SERVER=""
MODEL=""
SECONDS_LIMIT=""
REPEATS="2"
LIMIT=""
WORKFLOW=""
WORKFLOW_ROSS=""
TASKS=()

while [ $# -gt 0 ]; do
	case "$1" in
		-s) SERVER="${2:-}"; shift 2;;
		-m) MODEL="${2:-}"; shift 2;;
		-t) SECONDS_LIMIT="${2:-}"; shift 2;;
		-r) REPEATS="${2:-}"; shift 2;;
		-n) LIMIT="${2:-}"; shift 2;;
		--task) TASKS+=("${2:-}"); shift 2;;
		--task=*) TASKS+=("${1#--task=}"); shift;;
		--workflow) WORKFLOW="${2:-}"; shift 2;;
		--workflow=*) WORKFLOW="${1#--workflow=}"; shift;;
		--workflow-ross) WORKFLOW_ROSS="${2:-}"; shift 2;;
		--workflow-ross=*) WORKFLOW_ROSS="${1#--workflow-ross=}"; shift;;
		-h|--help) echo "$usage"; exit 0;;
		*) echo "Unknown option: $1. $usage" >&2; exit 2;;
	esac
done

[ -n "$SERVER" ] || { echo "Give -s <server>. $usage" >&2; exit 2; }
[ -n "$WORKFLOW" ] || { echo "Give --workflow <id>. $usage" >&2; exit 2; }
[ -n "$WORKFLOW_ROSS" ] || { echo "Give --workflow-ross <id>. $usage" >&2; exit 2; }
[ "$WORKFLOW" != "$WORKFLOW_ROSS" ] || { echo "--workflow and --workflow-ross must differ." >&2; exit 2; }
[[ "$REPEATS" =~ ^[1-9][0-9]*$ ]] || { echo "Invalid -r repeats: $REPEATS" >&2; exit 2; }
if [ -n "$SECONDS_LIMIT" ]; then
	[[ "$SECONDS_LIMIT" =~ ^[1-9][0-9]*$ ]] || { echo "Invalid -t seconds: $SECONDS_LIMIT" >&2; exit 2; }
fi
if [ -n "$LIMIT" ]; then
	[[ "$LIMIT" =~ ^[1-9][0-9]*$ ]] || { echo "Invalid -n limit: $LIMIT" >&2; exit 2; }
fi

EVAL_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_ROOT="$(cd "$EVAL_ROOT/../.." && pwd)"
cd "$REPO_ROOT"

if [ ${#TASKS[@]} -eq 0 ]; then
	for dir in "$EVAL_ROOT"/tasks/rtl-debug/dev-*; do
		[ -d "$dir" ] && TASKS+=("rtl-debug/$(basename "$dir")")
	done
fi
[ ${#TASKS[@]} -gt 0 ] || { echo "No default rtl-debug/dev-* tasks found." >&2; exit 2; }

if [ -n "$MODEL" ]; then
	export AGENT_BENCH_MODEL_OVERRIDES
	AGENT_BENCH_MODEL_OVERRIDES="$(node -e 'console.log(JSON.stringify({ [process.argv[1]]: process.argv[2] }))' "$SERVER" "$MODEL")"
fi

npx tsx "$EVAL_ROOT/scripts/ross_grid_report.ts" --check --workflow "$WORKFLOW" --workflow-ross "$WORKFLOW_ROSS"

COMMON_ARGS=(--server "$SERVER" -r "$REPEATS")
[ -z "$SECONDS_LIMIT" ] || COMMON_ARGS+=(-t "$SECONDS_LIMIT")
[ -z "$LIMIT" ] || COMMON_ARGS+=(-n "$LIMIT")
for task in "${TASKS[@]}"; do
	COMMON_ARGS+=(--task "$task")
done

GRID_DIR="$REPO_ROOT/runs/ross-grid/$(date -u +%Y%m%dT%H%M%SZ)-$$"
mkdir -p "$GRID_DIR"

echo "=== Cell A: opencode ==="
npx tsx "$EVAL_ROOT/scripts/project_tasks.ts" "${COMMON_ARGS[@]}" --mode opencode --output "$GRID_DIR/A"

echo "=== Cell B: opencode + ross ==="
npx tsx "$EVAL_ROOT/scripts/project_tasks.ts" "${COMMON_ARGS[@]}" --mode opencode --ross --output "$GRID_DIR/B"

echo "=== Cell C: harness ($WORKFLOW) ==="
npx tsx "$EVAL_ROOT/scripts/project_tasks.ts" "${COMMON_ARGS[@]}" --mode harness --workflow "$WORKFLOW" --output "$GRID_DIR/C"

echo "=== Cell D: harness ($WORKFLOW_ROSS) ==="
npx tsx "$EVAL_ROOT/scripts/project_tasks.ts" "${COMMON_ARGS[@]}" --mode harness --workflow "$WORKFLOW_ROSS" --output "$GRID_DIR/D"

echo ""
npx tsx "$EVAL_ROOT/scripts/ross_grid_report.ts" --workflow "$WORKFLOW" --workflow-ross "$WORKFLOW_ROSS" "$GRID_DIR/A" "$GRID_DIR/B" "$GRID_DIR/C" "$GRID_DIR/D"
