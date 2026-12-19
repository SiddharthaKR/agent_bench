# REL3-A6 replay inputs

Synthetic, public files for offline replays of the matched GPT-OSS 20B A6 runs (R3 `30939c7`).

- `l-oss6-reproducer.sv`: the reproducer `l-oss6`'s bench writer wrote, as recorded. It drops `wr_en` in the timestep of the
  sampling edge, so no write lands and its first failure is an unknown-only read.
- `l-oss3-sync_fifo.sv` and `l-oss3-acceptance.sv`: `l-oss3`'s repair, `full = (wr_ptr - rd_ptr) >= DEPTH`, which is wrong
  after the pointers wrap, and the acceptance bench that passed it.
- `tb_sync_fifo_scoreboard.sv`: an independent reference scoreboard at depth 16, written for these replays. Tests add it to a
  disposable copy's simulation set; the frozen `fifo-active-srcset` fixture is not changed.
- `l-oss7-reproducer.sv`: `l-oss7`'s round-2 reproducer, as recorded. It checks `empty` at the rising edge itself, before
  the write updates it, so it reports the stale value.
- `l-oss9-round1-sync_fifo.sv`, `l-oss9-round2-sync_fifo.sv` and `l-oss9-round3-sync_fifo.sv`: the three repairs `l-oss9`'s
  repair worker wrote (R3 `bf84a33`), as recorded: `(wr_ptr - rd_ptr) == DEPTH`, the `$signed` pointer variant, and a count
  register whose simultaneous read and write lose the update. Each was rejected before synthesis.
- `l-oss12-round1-sync_fifo.sv` and `l-oss12-round2-sync_fifo.sv`: the first two repairs of the failed `l-oss12` repeat (R3
  `12b5fd2`), as recorded. Round 1 is l-oss3's `>= DEPTH`. Round 2 reindents the whole file with spaces and compares a 5-bit
  signed difference with `DEPTH`, so `full` never asserts and the project bench times out.
