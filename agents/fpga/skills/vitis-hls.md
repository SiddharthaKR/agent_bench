---
name: vitis-hls
description: Vitis HLS interface and loop pragmas, classic/unified flows, csynth report metrics, and cosim checks.
always: false
---
Write synthesizable C/C++ kernels with explicit interface and loop pragmas.

## Pragmas
- Control: `#pragma HLS INTERFACE s_axilite port=return bundle=control` (and scalar arguments in `bundle=control`).
- Streaming data: pass `hls::stream<T> &` arguments (`#include <hls_stream.h>`) with `#pragma HLS INTERFACE axis port=<name>`. A plain pointer with `axis` needs `depth=<N>` for co-simulation, and N must not exceed the testbench data, or co-simulation crashes.
- Memory-mapped AXI: `#pragma HLS INTERFACE m_axi port=<name> offset=slave bundle=gmem0 depth=<N>`. Co-simulation reads N elements per port, so testbench buffers must hold at least N.
- Throughput: `#pragma HLS PIPELINE II=1` on inner loops; `#pragma HLS UNROLL` for small fixed bounds; `#pragma HLS ARRAY_PARTITION variable=<arr> complete dim=1` to remove BRAM port bottlenecks.

## Flows and Reports
- vitis_hls no longer exists in Vitis 2025.2. Run a Tcl script (`open_project`, `set_top`, `add_files`, `add_files -tb`, `open_solution`, `set_part`, `create_clock`, `csim_design`, `csynth_design`, `cosim_design`, `export_design -format ip_catalog`) with `vitis-run --mode hls --tcl scripts/hls.tcl`; on older releases `vitis_hls -f scripts/hls.tcl`.
- Per step with a config file (2023.2+), same `--work_dir` every time: C sim `vitis-run --mode hls --csim --config hls_config.cfg --work_dir hls_ws`; C synthesis `v++ -c --mode hls --config hls_config.cfg --work_dir hls_ws` (vitis-run has no `--csynth`); then co-simulation `vitis-run --mode hls --cosim ...` and IP export `vitis-run --mode hls --package ...`.
- The testbench includes the header by its real path (for example `#include "../src/<top>.h"`) and never includes the top `.cpp`: it is compiled on its own too, and the function would be defined twice.
- In `*_csynth.rpt`, verify estimated clock <= target period, Latency (min/max), Initiation Interval (II), and BRAM/DSP/FF/LUT counts.
- In `tb_<top>.cpp`, return `0` on golden pass and non-zero on mismatch so `csim_design` and `cosim_design` fail cleanly.
