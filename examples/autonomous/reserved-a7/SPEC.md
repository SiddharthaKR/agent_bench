# RESERVED: unseen A7 project (do not use for development)

Status: reserved for phase A7 acceptance. Not part of the development benchmark.
Never run it through `create_run`, never tune the harness against it, and never show it to a solver before the frozen acceptance run. Using it for any fix moves it into the development set permanently.

## Spec: UART transmitter with bounded FIFO

Single clock. Parameters `CLKS_PER_BIT` (>= 2) and `DEPTH` (power of two, 2..16). Ports: `clk`, `rst` (synchronous, active high), `wr_en`, `wr_data[7:0]`, `full`, `tx`.

- A write with `full` low pushes one byte. A write with `full` high is dropped and must not corrupt queued data.
- The transmitter sends 8N1 frames, least significant bit first, idle level high, one frame per queued byte in order, each bit lasting exactly `CLKS_PER_BIT` clocks.
- `full` is high exactly when the FIFO holds `DEPTH` bytes, excluding the frame in flight.
- Reset empties the FIFO, aborts any frame and returns `tx` high on the next edge.

Board facts: to be supplied by A1 from an approved source. This file records none.
