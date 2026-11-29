# Plan: multi-server network tests with readable results (drafted 2026-11-29, awaiting approval)

Goal: the agent runs a network test across several servers (for example iperf3 sender on A, receiver plus capture on B, the DOCA Flow app on a BlueField) and gets short, precise results. You see the same results as graphs, can save a run, and can compare two saved runs.

## Approved decisions
- **Reaching servers:** hosts named in `config.local.json`, each pointing to an alias in your `~/.ssh/config` (keys, jump hosts and ports live there). The harness runs `ssh`; no passwords stored, nothing installed on the servers.
- **Measured in v1:** iperf3 results (`-J`), interface counters before and after (`ethtool -S`, `ip -s link`, mlx5/DOCA port counters), a short packet capture digested with tshark, and ping/sockperf latency.
- **Results:** a results card with graphs in the chat and in the workflow step. "Save run" writes a results file in the project; saved files open in the same graph view; two saved runs can be compared (A vs B). Unsaved runs vanish with the session.
- **Safety:** measurement commands run without asking (iperf3, ping, sockperf, tcpdump/tshark, ethtool -S, ip -s link, cat, ls, ps, counter reads). Everything else asks you first (starting your app, sudo, config changes). reboot, shutdown, poweroff, halt, init 0/6, systemctl reboot/poweroff and PCI reset writes under /sys are **always refused**. Allow-list editable per host; a gear switch makes every remote command ask.

## Phases (each one: brief, build, test, try in the app, commit)

### N1. Hosts and remote processes
- Config: `hosts: { "<name>": { "ssh": "<alias>", "role"?: "...", "allow"?: [extra commands] } }`. A host without `ssh` runs on the machine Agent Bench runs on, so a test can use one server only (same tools, same safety rules), or mix that server with remote ones.
- One server, two NIC ports cabled together: the plan's example shows putting one port in a network namespace (`ip netns`), because otherwise Linux routes the traffic internally and it never crosses the wire. Commands inside the namespace (`ip netns exec <ns> iperf3 ...`) count as measurement when the inner command does.
- Tools: `host_run(host, cmd)` (short command, output digested), `host_start(host, cmd, name, ready?)` (long-running, optional "ready" line to wait for), `host_stop(name)`, `host_logs(name)`, `host_fetch(host, path)` (copy a pcap or log back, size-capped). Every started process is stopped when the session or workflow ends.
- General building blocks (idea from the Rex multiplexer: start, read, send, wait): also `host_send(name, text)` (input to a running program) and `host_wait(name, until)` (a "ready"/"done" line, or exit, with a time limit). iperf3, the DOCA app or `testpmd` are just commands on top; the agent can also watch another agent's output.
- Remote processes survive a dropped connection: started detached on the host (`tmux`/`screen` when present, else `nohup` with a PID file and a log file on the host), and reattached by name after the laptop sleeps or the app restarts.
- Built as Agent Bench tools, not MCP (they need the safety prompts, results cards and workflow steps). An optional MCP wrapper can come later, so GitHub Copilot (agent mode supports MCP) can use the same tools at the office.
- The safety classifier above, with tests for every blocked and allowed form (pipes, `&&`, `sudo`, `bash -c`).

### N2. Measurement and digests
- `net_iperf(client, server, options)`: starts the iperf3 server, runs the client with `-J`, returns throughput per interval, total, retransmits (TCP) or jitter/loss (UDP).
- `net_counters(hosts, ifaces)`: snapshot before and after, returns only the counters that changed, drops and errors first.
- `net_capture(host, iface, filter, seconds)` plus a tshark digest: packets and bytes, per-flow table (5-tuple, VLAN, VXLAN/GENEVE inner header), rate per 100 ms, reordering, malformed. Snap length and duration capped; pcap stays on the host unless fetched.
- `net_latency(from, to)`: ping or sockperf min/avg/p99.
- `net_expect`: you (or the agent) state the expected result ("flow X dropped", "VLAN 100 pushed", "≥ 90 Gbit/s", "loss < 0.1%"); the tool reports where the run differs, like `wave_diff`.

### N3. Results card, Save run, compare
- Card: throughput-over-time lines (one per stream or run), totals as numbers, a counters table with drops and errors in red, the flow table, latency.
- Save run → `net-results/<name>.json` in the project. Opening it shows the same view. Compare: pick two saved runs → side-by-side bars and overlaid throughput lines with the differences in numbers.
- "Open in Wireshark" button for a fetched pcap (shown when Wireshark is found), like the GTKWave button.

### N4. Example workflow (deletable, in `examples/`)
DOCA Flow test: start capture on B → start the DOCA app on the BlueField and wait for its ready line → run iperf3 for N seconds → stop all → counters, capture digest and expected-vs-observed → the agent fixes the app and the workflow loops back (at most 2 rounds).

### Later (separate briefs, after N4)
- **Local model as a helper for other tools** (now covered by item 10 of docs/plan-big-models.md, the MCP server for Copilot): an option on `npm run agent` that prints only the final answer, so GitHub Copilot can hand cheap jobs (boilerplate, TCL, Vivado log reading) to the local model and save cloud usage. At the office the cloud models are GitHub Copilot and the Gemini API (no Claude or Codex).
- **Agent status in terminal tabs (OSC 7501):** the terminal panel shows whether an agent running in a tab is working or waiting. Low priority.

## Known limits
- At 100 Gbit/s a tcpdump capture drops packets: rates and drops come from iperf3 and counters; the capture only checks headers and flows.
- Latency across two servers needs synchronised clocks for one-way numbers; v1 reports round-trip only.
- Rex (Superlogical) is a terminal multiplexer in closed beta, not a traffic tool; only its ideas are used, no dependency.

## Open questions (one at a time, before each phase)
- The exact counter names on your NICs and BlueField (we read them from a real host in N2).
- How the DOCA app prints "ready" and where its own counters come from.
