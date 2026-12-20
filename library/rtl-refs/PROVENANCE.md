# RTL reference provenance

Selective, offline reference set for the D4 retrieval experiment (see `docs/HARNESS-IMPROVEMENT-PLAN.md`, `r3-a6-d4-rag`).

- Repository: https://github.com/pulp-platform/common_cells (only external source)
- Pinned revision: `7bc4cf929b4140a340bc485cd39cb821e8fac9ed` (default-branch HEAD when fetched, 2026-12-20)
- License: Solderpad Hardware License v0.51 (SHL-0.51), a permissive Apache-2.0 based hardware license. The unmodified
  upstream text is in `LICENSE` (fetched at the pinned SHA). Each source file carries its upstream license header.
- Decision: the 12 small source files below are stored **verbatim and unmodified** under `src/` (about 55 KB), because
  SHL-0.51 permits redistribution with notices preserved and the files are small. No other repository file is copied.
  Excerpts in `index.json` are copied by line range from these files and checked by `test/rtl-refs.test.ts`.
- Naming: at this revision upstream renamed modules with a `cc_` prefix. `cc_fifo.sv` is the former `fifo_v3`
  (a deprecated `fifo_v3` wrapper only forwards to it). `sync.sv` is the deprecated wrapper for `tc_sync`
  (the primitive lives in another repository and is not indexed). Index ids keep the original names.

| File (src/) | Upstream path at pin | Index id |
|---|---|---|
| cc_fifo.sv | src/cc_fifo.sv | fifo_v3 |
| cc_cdc_fifo_gray.sv | src/cc_cdc_fifo_gray.sv | cdc_fifo_gray |
| cc_stream_register.sv | src/cc_stream_register.sv | stream_register |
| cc_spill_register.sv, cc_spill_register_flushable.sv | src/cc_spill_register*.sv | spill_register |
| cc_rr_arb_tree.sv | src/cc_rr_arb_tree.sv | rr_arb_tree |
| cc_lzc.sv | src/cc_lzc.sv | lzc |
| cc_counter.sv, cc_delta_counter.sv, cc_max_counter.sv | src/cc_*counter.sv | counter, delta_counter, max_counter |
| sync.sv | src/deprecated/sync.sv | sync |
| cc_sync_wedge.sv | src/cc_sync_wedge.sv | sync_wedge |

Principle notes in `index.json` are written in our own words and point at the module lines that illustrate them.
They are generic engineering guidance, never a benchmark-specific fix. Rebuild with
`node --experimental-strip-types scripts/build-rtl-refs.ts` (offline; reads `src/`, writes `index.json`).
