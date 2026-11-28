---
name: vitis-hls
description: Vitis HLS interface and loop pragmas, classic/unified flows, csynth report metrics, and cosim checks.
always: false
---
Write synthesizable C/C++ kernels with explicit interface and loop pragmas.

## Pragmas
- Control: `#pragma HLS INTERFACE s_axilite port=return bundle=control` (and scalar arguments in `bundle=control`).
- Streaming data: `#pragma HLS INTERFACE axis port=<name>`.
- Memory-mapped AXI: `#pragma HLS INTERFACE m_axi port=<name> offset=slave bundle=gmem0 depth=<N>`.
- Throughput: `#pragma HLS PIPELINE II=1` on inner loops; `#pragma HLS UNROLL` for small fixed bounds; `#pragma HLS ARRAY_PARTITION variable=<arr> complete dim=1` to remove BRAM port bottlenecks.

## Flows and Reports
- Classic: `vitis_hls -f scripts/hls.tcl` (`open_project`, `set_top`, `add_files`, `add_files -tb`, `open_solution`, `set_part`, `create_clock`, `csim_design`, `csynth_design`, `cosim_design`, `export_design -format ip_catalog`).
- Unified (2023.2+): `vitis-run --mode hls --csim --config hls_config.cfg` (or `--csynth`).
- In `*_csynth.rpt`, verify estimated clock <= target period, Latency (min/max), Initiation Interval (II), and BRAM/DSP/FF/LUT counts.
- In `tb_<top>.cpp`, return `0` on golden pass and non-zero on mismatch so `csim_design` and `cosim_design` fail cleanly.
