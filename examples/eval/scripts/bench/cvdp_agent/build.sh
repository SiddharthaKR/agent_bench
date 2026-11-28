#!/usr/bin/env bash
set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../../.." && pwd)"
cd "$REPO_ROOT"
docker build -f examples/eval/scripts/bench/cvdp_agent/Dockerfile -t agent-bench-cvdp .
