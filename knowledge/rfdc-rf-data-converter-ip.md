# RF Data Converter (RFDC) IP on RFSoC

Use this when: the design has ADCs or DACs on a Zynq UltraScale+ RFSoC, the block `usp_rf_data_converter`, or you need ADC/DAC data streams, tiles, sample rates or RFDC clocks.

日本語キーワード: RFDC, RF データコンバーター, ADC, DAC, タイル, サンプリング, クロック

## What is the RFDC?

The RF Data Converter IP (`xilinx.com:ip:usp_rf_data_converter`) wraps the hard ADC and DAC blocks inside an RFSoC device. It gives:
- one AXI4-Stream port per converter (or per I/Q pair) for sample data,
- one AXI4-Lite port (`s_axi`) so the processor can configure and read status,
- analog pins (for example `vin0_01`, `vout00`) that go to the board connectors.

Settings are made in the IP customization (or with `set_property CONFIG...`) and at run time through the RFdc software driver.

## Tiles and blocks

- Converters are grouped in **tiles**. Each tile has 2 or 4 converter **blocks** and its own clock and PLL.
- In Vivado the ADC tiles are numbered 224–227 and the DAC tiles 228–231. Inside the IP they are tile 0–3.
- Example: a Gen3 part with 8 ADCs and 8 DACs has 4 ADC tiles and 4 DAC tiles with 2 converters each. Other parts have quad tiles (4 converters per tile).

## AXI-Stream data ports: how are they named?

- ADC data comes **out** of the RFDC on master ports: `m<tile><block>_axis`, for example `m00_axis` (tile 0, block 0), `m02_axis`, `m10_axis`.
- DAC data goes **in** on slave ports: `s<tile><block>_axis`, for example `s00_axis`, `s10_axis`.
- Each tile's streams use one clock and reset: `m0_axis_aclk` / `m0_axis_aresetn` for ADC tile 0, `s0_axis_aclk` / `s0_axis_aresetn` for DAC tile 0.
- The numbers can skip (for example `m00_axis` and `m02_axis` in one tile), depending on tile type and real or I/Q mode. Always list them: `get_bd_intf_pins -of_objects [get_bd_cells rfdc]` (use the real cell name).

## Samples per clock and data width

- The stream carries several samples per fabric clock. Example: 16-bit samples, 8 samples per clock → TDATA is 128 bits.
- Fabric clock = sample rate / decimation (or interpolation) / samples per clock. Example: 4 GSPS, decimation 8, 4 samples per clock → 125 MHz.
- Real mode: one stream per converter. I/Q mode (with the mixer): I and Q may come on separate streams.

## Clocks you must provide

- A **reference clock** per tile from the board clock chip (for example LMK/LMX devices). The tile PLL makes the sample clock from it.
- The **AXI-Stream fabric clocks** (`m*_axis_aclk`, `s*_axis_aclk`), usually from a Clocking Wizard or the tile's output clock (`clk_adc0`, `clk_dac0`).
- The AXI4-Lite clock `s_axi_aclk` and reset `s_axi_aresetn`, usually from the processor's clock and a Processor System Reset.

## Common tasks

- **Watch ADC data with an ILA**: monitor the `m<tile><block>_axis` streams with a System ILA slot each (see vivado-add-ila-debug-core.md). Use the same clock as that tile's stream.
- **Send DAC data from your own logic**: drive `s<tile><block>_axis` from an AXI-Stream master in the same clock domain. TVALID must stay high while you have samples.
- **Change sample rate or decimation**: in the IP settings, then check the new fabric clock and update clocking.
- **Multi-tile sync (MTS)**: needed when channels on different tiles must be phase-aligned; it uses SYSREF from the clock chip.

## Software side

- Bare metal / Vitis: the `rfdc` driver (`XRFdc_*` functions), for example `XRFdc_CfgInitialize`, `XRFdc_StartUp`, `XRFdc_SetMixerSettings`, `XRFdc_GetIPStatus`.
- Linux / PYNQ: the `xrfdc` Python package configures tiles and reads status.
- A tile that does not reach state 15 ("running") after start-up usually has a missing or wrong reference clock.
