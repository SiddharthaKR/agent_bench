# Development checks v1

Version `v1` of stronger public reproducers for E2. They are development variants, not the frozen R6.2 public
checks in `examples/eval/fixtures/rtl-debug/checks/`, which stay unchanged. Nothing here is copied into a task
workspace by the current runners.

Derivation rule: each check is written only from the task's public `task.md` and the module's port list. It holds a
small reference model of the described behaviour, runs directed sequences for each behaviour family the text names,
then deterministic pseudo-random traffic (xorshift, fixed seed). It never reads or imitates the private judge
(`check/tb.sv`) or `check/reference/`. Where the text is silent the check stays silent: e.g. `relock` is only driven
while the lock is open, `m_data` is only compared while `m_valid` is high, and `s_ready` is only required low when a
word would otherwise be lost.

Convention: `module public_repro`, prints `PASS` or calls `$fatal`, and prints at most 12 rows of
`cycle N: <signal> expected X, got Y (inputs...)`. Interface preservation (a port turned from output to input) is
checked by the runner in `examples/eval/scripts/e2_devcheck_replay.ts` (`strictPorts`), because it is not visible in
simulation.

| Task | Families |
|---|---|
| d2-reset-load | rst vs load priority, sticky `full` (set regardless of en, held across en=0 and load, cleared only by rst), wrap |
| d2-vr-capture | valid/ready backpressure, data stable while stalled, full throughput, accept on the departure edge, reset |
| d2-fsm-lock | progress held on en=0 at each position, "1" restarts, wrong digits abandon, relock independent of en, reset |
| d2-reset-pipe | reset discards words at every pipeline age and on the reset edge, latency, flow after reset |
| d2-edge-rise | one pulse per rising edge, long high levels, previous sample low after reset |

Validation: `examples/eval/test/dev-checks.test.ts` (original fails, reference passes, mutants in `*/mutants/` fail).
Replay over delivered RTL: `examples/eval/scripts/e2_devcheck_replay.ts`.
