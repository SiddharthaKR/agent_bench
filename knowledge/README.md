# Knowledge library: what is here

Use this when: you need to know which document to search for a topic.

日本語キーワード: ナレッジ一覧, 目次, ドキュメント

Every document is short and plain. Search with knowledge_search using a question or key words.

| Document | Topic |
|---|---|
| agent-bench-which-tool.md | Which Agent Bench tool to call for each job, with the call format |
| agent-bench-read-and-search-big-projects.md | repo_map, search_code, read_file and trace_drivers in a big project |
| agent-bench-add-new-module.md | Add a new Verilog module: write_file, compile, run_sim, rtl_lint |
| agent-bench-modify-existing-code.md | Change existing code safely with edit_text and compile |
| agent-bench-debug.md | Debug compile, simulation and Vivado errors: trace_drivers, wave tools, knowledge_search |
| agent-bench-learn-about-ip.md | Learn an IP's VLNV, pins and parameters: ip_search, ip_pins, ip_params |
| agent-bench-change-block-design.md | Change a block design with bd_info and a bd_edit list (bd_apply for what a list cannot say), using only names you have seen |
| vivado-add-ila-debug-core.md | Add an ILA or System ILA debug core to a block design, monitor AXI-Stream, clock and reset |
| vivado-block-design-tcl.md | Block design Tcl commands: find cells, pins, nets; create, connect, validate, save |
| vivado-common-errors.md | Vivado error messages and what to do (BD 41-701, Common 17-170, invalid command name) |
| rfdc-rf-data-converter-ip.md | RF Data Converter (RFDC) IP on RFSoC: ADC and DAC tiles, AXI-Stream ports, clocks |
| axi-protocol-overview.md | AXI4, AXI4-Lite and AXI4-Stream: channels, what each is for |
| axi-stream-handshake.md | TVALID / TREADY handshake rules, backpressure, Verilog example |
| axi-lite-register-block.md | AXI4-Lite register block: write and read channels, Verilog skeleton |
| verilog-new-module.md | Create a new Verilog module and add it to a Vivado project or block design |
| vivado-batch-build.md | Run synthesis, implementation and bitstream from Tcl; read timing and utilization |
| timing-constraints-and-cdc.md | XDC clocks, I/O delays, clock domain crossing, false paths |
| vivado-versions-2023-2025.md | Working with Vivado 2023.2 and 2025.2: open, upgrade IP, find IP versions |
| vitis-application-basics.md | Export hardware (XSA) from Vivado, create a Vitis platform and bare-metal app |

All examples use generic names such as `my_ila`, `stream_a`, `clk_main`. Read the real names from the design first.
