# Brief: network tests, phase N1 — hosts and remote processes

Read `briefs/common.md` and `docs/plan-network-test.md` (section N1 and "Approved decisions") first. The plan is approved; follow it exactly. Work in this folder on the current branch. Do not run git commands; the reviewer commits after review. Anything still unclear goes under "Decisions to confirm" in the round notes, with the smallest choice taken.

TDD: write each test first, see it fail, then code. No new packages. Never touch `workflows/workflow-1.json`, `workflows/tutorial-counter.json`, `config.local.json`, `autoresearch/`, `workflow-tutorial/`. Tests must never ssh to a real host: inject the command runner and use fakes.

## Build (in `src/tools/hosts/`)

1. **Config:** `hosts: { "<name>": { "ssh"?: "<alias from ~/.ssh/config>", "role"?: string, "allow"?: string[] } }` in `config.json` / `config.local.json` (merged by name, like `mcpServers`). A host without `ssh` runs on the local machine. Never store or accept passwords.
2. **Tools** (for the agents that list them; add them to `fpga` and `dpu` tool lists off by default, and to the Agents screen "+ Add tool" Built-in group):
   - `host_run(host, cmd)`: short command, time limit, output trimmed (reuse the Xilinx digest path when it applies).
   - `host_start(host, cmd, name, ready?)`: long-running, started detached on the host: `tmux` if present, else `screen`, else `nohup` with a PID file and a log file under `~/.agentbench/proc/<name>.{pid,log}` on that host. Optional `ready` text: wait (time-limited) until it appears in the log.
   - `host_logs(name, lines?)`: last lines of its log.
   - `host_send(name, text)`: input to the running program (tmux/screen send-keys; for nohup, refuse with a clear line).
   - `host_wait(name, until?, seconds)`: until a text appears, or the process exits; reports which.
   - `host_stop(name)`: stop it (process group), report the exit.
   - `host_fetch(host, path)`: copy one file back into the project's `.agentbench/fetched/`, size cap 50 MB, refuse larger with the size.
   - Reattach by name: a session or app restart finds still-running processes from the PID/tmux name. Every process a session or workflow started is stopped when that session or workflow ends (unless the user stops the session with "keep processes", not needed in N1: always stop).
3. **Safety** (approved): measurement commands run without asking: `iperf3`, `ping`, `sockperf`, `tcpdump`, `tshark`, `ethtool -S`, `ethtool -i`, `ip -s link`, `ip addr`, `ip route`, `cat`, `ls`, `ps`, `uptime`, `nproc`, `free`, and reading counters under `/sys/class/net/*/statistics` — plus the host's `allow` list. `ip netns exec <ns> <cmd>` counts as the inner command. Everything else asks the user first through the existing "ask me" flow (reuse how edits ask). Always refused, even with approval: `reboot`, `shutdown`, `poweroff`, `halt`, `init 0`, `init 6`, `systemctl reboot|poweroff|halt`, and writes to `/sys/bus/pci/**/reset` or `remove`. Parse pipes, `;`, `&&`, `||`, `$( )`, backticks, `sudo`, `bash -c`, `sh -c`: every part must pass. Gear setting in the Harness group: "Ask before every remote command" (default off).
4. **Docs:** `docs/HOWTO.md` (add a host, ssh alias, one-server namespace note from the plan), `docs/GUIDE.md` and `web/src/guide/steps.ts` together.

## Checks before finishing

`npx.cmd tsc --noEmit`, `npx.cmd tsc --noEmit -p web/tsconfig.json`, `npm.cmd run web:build`, `npx.cmd vitest run --testTimeout=60000 --hookTimeout=60000` with `C:/iverilog/bin` on PATH. Also run `host_run` and `host_start`/`host_wait`/`host_stop` once against the local machine (a host without `ssh`) with a harmless command (`ping -n 3 127.0.0.1` on Windows), and paste the output into the notes.

Round notes: `docs/rounds/2026-11-29-network-n1.md` (built, decisions to confirm, checks, not checked).
