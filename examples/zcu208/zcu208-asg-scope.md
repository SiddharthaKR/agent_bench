---
name: zcu208-asg-scope
description: Register map, capture timing, RFDC clocks and software handoff for the private target RFSoC asg_scope_pyrpl design.
always: false
---
## Software interface

- ASG at `0x40000000` (4 KiB). CTRL +0x00 bits 0/1 start/stop. STATUS +0x04 bit 0 is running. MODE +0x08 bit 0 loops. LEN +0x0C holds beats (clamp to 1–512). CH_EN +0x10 enables channels [7:0]. Beat 0 and the one-cycle `trig_out` pulse coincide.
- Scope at `0x40010000` (4 KiB). CTRL +0x00 bit 0 arms. STATUS +0x04 bits 0/1/2 are armed/triggered/done. ARM latches TRIG_CFG +0x08, signed 16-bit LEVEL +0x0C and 9-bit PRETRIG +0x10. TRIG_CFG[6:4] selects the channel. Sources [1:0] are 0 rising ADC level (also 3), 1 `ext_trig`, 2 `asg/trig_out` wired to `scope/asg_trig`. IRQ_EN +0x14 bit 0 gates done onto `scope_irq`. Read TRIG_POS +0x18 for the sample within the trigger beat and WINDOW_START +0x1C for the oldest word.
- CDMA registers at `0x40020000` (64 KiB). CPU and CDMA see ASG, scope and host buffers at `0xC0000000`, `0xC0100000` and `0xC0200000` (64, 64 and 128 KiB). Signed little-endian sample offset is `128*k + 16*c + 2*p`. Capture beat j uses word `(WINDOW_START + j) % 512`.
- Data BRAMs are 512 × 1024 bits. CPU uses port A. Module port B uses byte address `128*k` and 128 byte enables. Disable its output register to preserve the one-cycle read.

## Clocks and integration

- 4 GS/s ÷ 2 ÷ 8 samples/beat = 250 MHz. Enable each slice with its decimation/interpolation and width in one operation so all enabled streams agree. Apply tile settings with the first enabled slice. Enable the PLL before or with the reference and sample rates (without PLL they must match).
- Each ADC tile uses its own reference. Set Clock_Dist=1 on DAC228/230 first. Enable DAC229/231 with Clock_Source=4/6 respectively and matching PLL settings.
- Query the configured instance with `get_bd_pins -of_objects` and `get_bd_intf_pins -of_objects` followed by the cell object. Use `report_property` on the returned pins before connecting. Guessed names cause BD 5-235 and BD 41-701.
- For missing Device IDs, check compile_commands.json, xparameters.h and the driver signature. SDT RFDC lookup takes XPAR_XRFDC_0_BASEADDR. Legacy lookup takes the generated Device ID. For a processor-equipped XSA, build the A53 standalone platform with libmetal, import the app sources, build, check the return code and record the ELF and input hashes.
