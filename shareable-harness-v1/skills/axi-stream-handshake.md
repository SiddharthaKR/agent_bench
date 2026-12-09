---
name: axi-stream-handshake
description: Diagnose AXI4-Stream handshake, stalls, and frame boundaries in RTL.
match: \btvalid\b|\btready\b|AXI4?-?Stream|handshake
---

- Count a transfer on a rising clock edge only when both `TVALID` and `TREADY` are asserted. Advance output-beat and packet counters on accepted beats.
- While `TVALID` is high and `TREADY` is low, hold `TVALID`, `TDATA`, and associated sideband fields such as `TLAST` stable. Assert `TLAST` with the final beat, including across a stall.
- Inspect the first incorrect transfer. Record the cycle, expected and actual data, `TVALID`, `TREADY`, and `TLAST`. Check whether the error began before the transfer.
- Verify with an always-ready sink, a stall on the final beat, and back-to-back frames. Preserve the design's reset, throughput, and latency requirements.
