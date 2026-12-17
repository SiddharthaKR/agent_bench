---
name: rfsoc-clocking
description: RFSoC clock planning: converter reference clocks and tile PLLs, external clock chips, SYSREF, and fabric stream clocks.
always: false
---
Use this when choosing or debugging clocks for RF Data Converter tiles and the fabric logic around them.

## Converter clocks
- A tile samples from an external sample clock (`*_PLL_Enable` false: the clock pin runs at the sample rate) or from its PLL (`*_PLL_Enable` true: `*_Refclk_Freq` is multiplied to `*_Sampling_Rate`). Validate after every change.
- Some devices share one tile's clock with others (`*_Clock_Source`, `*_Clock_Dist`). Check which tile receives the board clock.
- Boards make these clocks with external chips, typically a jitter cleaner (such as LMK04828) for fabric and SYSREF clocks and RF synthesizers (such as LMX2594) for tile clocks. Software programs them before the converters start, from the board vendor's register files; never compute register values. PYNQ: `xrfclk.set_ref_clks(lmk_freq=..., lmx_freq=...)`. `XRFdc_DynamicPLLConfig` switches a tile between external clock and PLL.
- A tile that never reaches the running state usually lacks a correct reference clock.

## Fabric clocks
- Every stream clock must equal its tile's `*_Fabric_Freq` (see `rfsoc-rfdc`). Sources: a fabric clock from the clock chip on a clock-capable pin into an MMCM, or `clk_adcN`/`clk_dacN` into an MMCM. Prefer the clock chip when multi-tile sync or repeatable latency matters.
- ADC, DAC, AXI-Lite and DMA clocks usually differ. Load `cdc` for anything that moves between them.
- In a block design, set `FREQ_HZ` on clock ports and nets to the real rate; `bd_info` lists each clock net with `FREQ_HZ` and `CLK_DOMAIN`.

## SYSREF
- SYSREF frequency must be an integer fraction of every related clock: reference clocks, sample rates, stream clocks and the fabric reference clock.
- Analog SYSREF goes to `sysref_in`. The fabric copy enters on a clock-capable pin, is registered in the fabric reference clock domain, then in each stream clock domain, before `user_sysref_adc`/`user_sysref_dac`.
- Take SYSREF and fabric clocks from the same chip so their phase is fixed.

## Constraints
Every clock that enters on a pin needs `create_clock` with its real period. MMCM outputs and clocks the IP constrains are derived; do not create them again. Check with `report_clocks`, and load `xdc-timing-closure`.
