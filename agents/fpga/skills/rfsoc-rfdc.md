---
name: rfsoc-rfdc
description: RFSoC RF Data Converter IP: tile settings, stream clock rates, sample format, multi-tile sync and bring-up checks.
always: false
---
Read the real settings of the RF Data Converter IP (`usp_rf_data_converter`); never assume them.

## Settings
- Read with Tcl, not from the `.bd` file: `report_property [get_bd_cells <rfdc>] CONFIG.ADC*` (and `CONFIG.DAC*`), or the project's `bd_info` tool.
- `ADC0_*` to `ADC3_*` are ADC tiles 224-227; `DAC0_*` to `DAC3_*` are DAC tiles 228-231; `ADC224_En`/`DAC228_En` enable a tile. Per-converter names end in tile and block: `ADC_Decimation_Mode00` is tile 0, block 0.
- Main ones: `ADC0_Sampling_Rate` (GSPS), `ADC0_Refclk_Freq`, `ADC0_PLL_Enable`, `ADC0_Fabric_Freq` (required stream clock, MHz), `ADC_Data_Type00` (0 real, 1 I/Q), `ADC_Decimation_Mode00`, `ADC_Data_Width00` (samples per word), `ADC_NCO_Freq00`. DACs use `DAC` and `Interpolation_Mode`.

## Stream clock and data
- `m0_axis_aclk` (ADC tile 0) or `s0_axis_aclk` (DAC tile 0) must run at that tile's `*_Fabric_Freq` = sample rate / decimation or interpolation / samples per word. Example: 2.0 GSPS, decimation 4, 4 samples per word: 125 MHz. A wrong rate repeats or drops samples with no error. After any rate change, read `*_Fabric_Freq` back and fix the clock and the logic in that domain.
- `clk_adcN`/`clk_dacN` run at `*_Outclk_Freq`; they can feed an MMCM but are not the stream clock.
- Samples are 16-bit two's complement, converter bits at the top; the first sample is in the lowest 16 bits. I/Q uses two streams (`m00_axis` I, `m01_axis` Q for tile 0 block 0).
- An ADC stream sends a word every cycle and ignores `TREADY`: keep up or use a FIFO. A DAC stream needs valid data every cycle.
- Clocks and SYSREF: load `rfsoc-clocking`. Multi-tile sync (`ADC0_Multi_Tile_Sync`) adds `user_sysref_adc`/`user_sysref_dac`; drive them with SYSREF registered in the stream clock domain.

## Bring-up order
Stop at the first failure:
1. Reference clock present; board clock chips programmed before the converters start.
2. Each tile reaches the running state (`XRFdc_GetIPStatus` tile state 15).
3. Stream clock equals `*_Fabric_Freq`; measure with a counter against a known clock.
4. Format: real or I/Q, sample order, signedness.
5. Mixer, NCO and Nyquist zone match the signal.
6. Multi-tile sync last.
The error library has entries for these symptoms; match one before changing RTL. Change settings in a block design change script with `set_property CONFIG.<name>`, validate, then read `*_Fabric_Freq` back.
