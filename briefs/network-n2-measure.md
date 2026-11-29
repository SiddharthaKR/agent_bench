# Brief: network tests, phase N2 — measurement and digests

Read `briefs/common.md` and `docs/plan-network-test.md` (sections N2 and "Approved decisions") first. The plan is approved; follow it exactly. Build on N1 (`src/tools/hosts/`, commit 06cb367): every remote command goes through the N1 host runner and safety check. Work in this folder on the current branch. Do not run git commands. Anything still unclear goes under "Decisions to confirm" in the round notes, with the smallest choice taken.

TDD: test first, see it fail, then code. No new packages. Never touch `workflows/workflow-1.json`, `workflows/tutorial-counter.json`, `config.local.json`, `autoresearch/`, `workflow-tutorial/`. Tests never reach a real host: use the injected runner with recorded outputs in `test/fixtures/net/` (hand-written, realistic: iperf3 `-J` TCP and UDP, `ethtool -S` from an mlx5 NIC, `ip -s link`, tshark field output, ping and sockperf).

## Build (in `src/tools/net/`)

1. `net_iperf(client, server, options)`: start `iperf3 -s` on the server host (N1 `host_start`, one-off), run the client with `-J` (time, parallel streams, UDP and bitrate, reverse, port, bind address, and an optional `netns` per side), stop the server. Return: total and per-interval throughput (Gbit/s, one decimal), per stream when parallel, TCP retransmits, UDP jitter and loss %, CPU use reported by iperf3. Keep the raw JSON in the run result (for N3), not in the reply.
2. `net_counters(hosts, ifaces, action: "start" | "stop")`: snapshot `ethtool -S` (fall back to `/sys/class/net/<if>/statistics`) and `ip -s link`; on stop, return only counters that changed, with drops, discards, errors and `out_of_buffer`-style counters first, then rates per second.
3. `net_capture(host, iface, filter, seconds, snaplen?)`: `tcpdump` on the host with a capped duration (≤ 60 s), snap length (default 128) and packet count; then tshark on the same host: packets and bytes, per-flow table (5-tuple, VLAN, VXLAN/GENEVE inner 5-tuple), packet rate per 100 ms, reordering (TCP analysis flags), malformed. The pcap stays on the host; its path is in the reply for `host_fetch`.
4. `net_latency(from, to, tool: "ping" | "sockperf", seconds)`: min / avg / p99 / max RTT and loss.
5. `net_expect(result, rules)`: rules such as `throughput >= 90 Gbit/s`, `loss < 0.1 %`, `retransmits == 0`, `flow <match> count == 0` (dropped), `flow <match> vlan == 100`, `counter <name> delta == 0`. Returns PASS or the rules that failed with the measured value, like `wave_diff`.
6. Each tool's reply stays short (≤ 40 lines). Every tool also returns a structured result object (typed in `src/shared/`) that N3 will draw; store it with the session's events.
7. Tools are added to the `dpu` and `fpga` agents' available list (off by default) and to "+ Add tool" (Built-in group, a "Network" sub-heading).

## Tidy from N1

`askRemote` is passed through a type cast; add it properly to the shared request types in `src/shared/api.ts` and remove the cast.

## Docs

`docs/HOWTO.md` (a short "run an iperf3 test" example, the one-server namespace note), `docs/GUIDE.md` and `web/src/guide/steps.ts` together.

## Checks before finishing

`npx.cmd tsc --noEmit`, `npx.cmd tsc --noEmit -p web/tsconfig.json`, `npm.cmd run web:build`, `npx.cmd vitest run --testTimeout=90000 --hookTimeout=90000` with `C:/iverilog/bin` on PATH. If `iperf3` is on this PC, run `net_iperf` on the local host against itself for 3 seconds and paste the reply; if not, say so in the notes.

Round notes: `docs/rounds/2026-11-29-network-n2.md`.
