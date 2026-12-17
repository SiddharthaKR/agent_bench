---
name: cdc
description: Move signals safely between clock domains: synchronizers, pulses, multi-bit data, asynchronous FIFOs and resets.
always: false
---
First list every clock domain on the path; `bd_info` shows clock nets and stream clocks in a block design. Any signal driven in one domain and used in another is a crossing.

## Pick the structure
- A slow single-bit level: two or more flip-flops in the destination domain with `ASYNC_REG`, or `xpm_cdc_single`.
- A one-cycle pulse: `xpm_cdc_pulse`, or a toggle, a synchronizer and an edge detector. A plain synchronizer can miss it.
- A counter or pointer that changes by one: gray code with `xpm_cdc_gray`.
- A multi-bit value that changes rarely: `xpm_cdc_handshake`, or hold the data stable and synchronize a valid and acknowledge pair. Never synchronize each bit of a bus separately.
- A data stream: an asynchronous FIFO. Use `xpm_fifo_async` or `xpm_fifo_axis` in RTL, or in a block design `axis_data_fifo` with independent clocks or `axis_clock_converter`. Size it for the rate difference.
- AXI memory-mapped across clocks: SmartConnect or an AXI interconnect handles it when each port gets its own clock.
- Resets: assert asynchronously and release synchronously in each domain, with `xpm_cdc_async_rst` or one `proc_sys_reset` per clock in a block design.

## Rules
- Register the signal in the source domain before it crosses. Put no logic between that register and the first synchronizer stage.
- Synchronize a signal once and use the synchronized copy. Do not send it through several synchronizers and combine the results.
- XPM CDC macros carry their own timing constraints. For a hand-written synchronizer, set `ASYNC_REG` and constrain the crossing with `set_max_delay -datapath_only` (load `xdc-timing-closure`).
- An ILA samples on one clock. Probes from another domain show misleading values; use one ILA per clock domain, or cross the signals first.
- Simulation does not prove a crossing is safe. After synthesis, `report_cdc` must show no unsafe crossings, and `report_clock_interaction` must show each clock pair as timed or deliberately asynchronous.
