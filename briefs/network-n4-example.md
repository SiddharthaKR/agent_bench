# Brief: network tests, phase N4 — example DOCA Flow test workflow

Read `briefs/common.md` and `docs/plan-network-test.md` (section N4) first. The plan is approved. Build on N1–N3 (host tools in `src/tools/hosts/`, measurement tools in `src/tools/net/`, results card). Work in this worktree on its branch. Do not run git commands. TDD where there is code. No new packages. Unclear points go under "Decisions to confirm" with the smallest choice taken.

This phase adds **only example files** (deletable, like `examples/zcu208` and `examples/pyrpl`). Do not change `src/` loaders or the workflow selector (another builder is changing workflow grouping right now). If the example cannot be loaded without a loader change, stop and write that in the notes.

## Add `examples/network/`

1. `doca-flow-test.json` — a workflow in the same format as `examples/zcu208/zcu208-asg-scope.json`:
   - variables: `sender` (host name), `receiver`, `dpu`, `iface`, `app_cmd` (command that starts the DOCA app), `app_ready` (its ready text), `seconds` (default 10), `expect` (rules for `net_expect`, e.g. `throughput >= 90 Gbit/s; loss < 0.1 %`);
   - steps: counters start on sender and receiver → start capture on the receiver (short, capped) → start the DOCA app on the DPU (`host_start` with `ready`) → `net_iperf` sender → receiver for `seconds` → stop app and capture → counters stop → capture digest → `net_expect` → on failure, an agent step (agent `dpu`) that reads the results and fixes the app, then back to "start the DOCA app", at most 2 rounds;
   - every started process is stopped at the end, also on failure.
   Use whatever step types exist today (command steps calling the tools through the CLI or agent steps with the tools preloaded — read `src/workflow.ts` and the existing examples to pick; do not invent a new step type).
2. `one-server-netns.json` — the same test on one server with two ports cabled together: the setup step puts one port into a network namespace (`ip netns add`, `ip link set <if> netns <ns>`, addresses), iperf3 runs across the namespaces, cleanup removes the namespace. Setup and cleanup are not measurement commands, so they ask the user (N1 safety); say so in the README.
3. `README.md` — what each workflow does, the `hosts` entries to put in `config.local.json` (example with ssh aliases), the variables, how to read the results card, Save run and Compare, and how to restore a deleted example (one line pointing to `examples/README.md`).
4. A `dpu` agent skill `examples/network/doca-flow-test.md` (same format as other example skills): how to read the results card numbers, common DOCA Flow failure patterns (rule not matching → flow counters zero, wrong VLAN/encap action, hairpin queue misconfig, drops on `rx_out_of_buffer`), and to change one thing per round.
5. Add a line for `examples/network` to `examples/README.md` restore section.

## Tests

A test that both workflows load and pass `validateWorkflow`, like `test/zcu208-asg-scope.test.ts`.

## Checks

`npx.cmd tsc --noEmit`, `npx.cmd tsc --noEmit -p web/tsconfig.json`, `npx.cmd vitest run --testTimeout=90000 --hookTimeout=90000` with `C:/iverilog/bin` on PATH.

Round notes: `docs/rounds/2026-11-29-network-n4.md`.
