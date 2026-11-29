# Brief: network tests, phase N3 — results card, Save run, compare

Read `briefs/common.md` and `docs/plan-network-test.md` (sections N3 and "Approved decisions") first. The plan is approved; follow it exactly. Build on N2 (`src/tools/net/`, `src/shared/net.ts`, commit 7829e42): the structured `netResult` stored on step events is the data source. Work in this folder on the current branch. Do not run git commands. Unclear points go under "Decisions to confirm" with the smallest choice taken.

TDD: test first, see it fail, then code. No new packages (draw charts as plain SVG, like `web/src/work/WaveView.tsx`). Never touch `workflows/workflow-1.json`, `workflows/tutorial-counter.json`, `config.local.json`, `autoresearch/`, `workflow-tutorial/`. Keep the UI uncluttered (owner's rule): no new screens, no new always-visible panels.

## Build

1. **Results card** in the chat feed (`web/src/work/Feed.tsx`) and on workflow step results, shown for a step with a `netResult`:
   - Numbers first: total throughput, retransmits or jitter/loss, RTT min/avg/p99, expect verdict (PASS or failed rules).
   - Throughput over time: one SVG line per stream (or per run), Gbit/s on the y axis, seconds on the x axis, hover shows the value.
   - Counters table: only changed counters, drops/errors/discards in red.
   - Flow table from a capture (5-tuple, VLAN, inner header, packets, rate), capped at 20 rows with "N more".
   - Collapsed by default to a one-line summary; click to open.
2. **Save run:** a button on the card. Asks for a short name (default: tool + time), writes `net-results/<name>.json` in the project (the `netResult` plus task text, host names, time). Unsaved results are not written anywhere (approved: unsaved runs vanish with the session).
3. **Saved run view:** opening a `net-results/*.json` file in the editor shows the same card (full size), like `.vcd` opens the wave view.
4. **Compare:** in the saved run view, "Compare with…" lists other files in `net-results/`; picking one shows A vs B: bars for totals, overlaid throughput lines (A and B in two colors with a legend), and a numbers table with the difference and % change; counters side by side.
5. **Open in Wireshark:** for a capture whose pcap was fetched with `host_fetch`, a button that opens it in Wireshark, shown only when Wireshark is found (`wireshark` config setting, PATH, `C:/Program Files/Wireshark/Wireshark.exe`); path must be inside the open folder; reuse the GTKWave launcher pattern (`src/server/gtkwave.ts`). Hidden by a "Wireshark button" switch in the gear Harness group (default on).
6. Charts must read well in light and dark themes (use the existing CSS variables in `web/src/theme.css`).

## Docs

`docs/GUIDE.md` and `web/src/guide/steps.ts` together (one short guide step about results, Save run and compare), `docs/HOWTO.md` (compare two runs).

## Checks before finishing

`npx.cmd tsc --noEmit`, `npx.cmd tsc --noEmit -p web/tsconfig.json`, `npm.cmd run web:build`, `npx.cmd vitest run --testTimeout=90000 --hookTimeout=90000` with `C:/iverilog/bin` on PATH. Add two sample saved runs under `test/fixtures/net-results/` (from the N2 fixtures) and use them in the view and compare tests.

Round notes: `docs/rounds/2026-11-29-network-n3.md`.
