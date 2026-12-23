# Add an ILA debug core to a Vivado block design

Use this when: the user asks to add an ILA, a debug core, a logic analyzer, or to probe or monitor signals or AXI-Stream connections in a block design.

日本語キーワード: ILA の追加, デバッグコア, ロジックアナライザ, 信号の観測, モニター, プローブ

## Which core should I use?

- To watch AXI-Stream, AXI4 or AXI4-Lite connections: use **System ILA**, VLNV `xilinx.com:ip:system_ila:1.1`. It has one monitor slot per interface.
- To watch plain wires or buses (native signals): use System ILA in NATIVE mode, or the plain ILA `xilinx.com:ip:ila:6.2`.
- One debug core per clock domain. All signals on one core must use the same clock.
- The exact version may differ in your Vivado release. Check it with: `get_ipdefs -filter {NAME == system_ila}` (or use ip_search).

## Steps for AXI-Stream connections (System ILA)

1. Read the design first: list the cells and the AXI-Stream nets. Never guess names.
   - `get_bd_cells`
   - `get_bd_intf_nets`
   - The clock of a stream: the clock pin of the block that drives it, for example `get_bd_pins -of_objects [get_bd_cells <block>] -filter {TYPE == clk}`.
2. Decide which streams to watch: **every** stream the request names, not a sample. "The ADC streams" means all ADC streams in the design's stream list, so count them. A System ILA has up to 16 slots (ip_params shows `C_NUM_MONITOR_SLOTS = 1 (0 to 16)`); for more streams, add a second core.
3. Create the core with one slot per stream, and connect each slot to the stream's **master** ("from") pin. The stream keeps working; the ILA only listens. Write one CONFIG.C_SLOT_n_INTF_TYPE and one connect line per stream, numbered from 0, and set C_NUM_MONITOR_SLOTS to how many there are. This example watches three streams; add or remove lines for your count:
   ```tcl
   set ila [create_bd_cell -type ip -vlnv xilinx.com:ip:system_ila:1.1 my_ila]
   set_property -dict [list CONFIG.C_MON_TYPE {INTERFACE} CONFIG.C_NUM_MONITOR_SLOTS {3} \
     CONFIG.C_SLOT_0_INTF_TYPE {xilinx.com:interface:axis_rtl:1.0} \
     CONFIG.C_SLOT_1_INTF_TYPE {xilinx.com:interface:axis_rtl:1.0} \
     CONFIG.C_SLOT_2_INTF_TYPE {xilinx.com:interface:axis_rtl:1.0}] $ila
   connect_bd_intf_net [get_bd_intf_pins /src_a/M_AXIS] [get_bd_intf_pins my_ila/SLOT_0_AXIS]
   connect_bd_intf_net [get_bd_intf_pins /src_b/M_AXIS] [get_bd_intf_pins my_ila/SLOT_1_AXIS]
   connect_bd_intf_net [get_bd_intf_pins /src_c/M_AXIS] [get_bd_intf_pins my_ila/SLOT_2_AXIS]
   ```
4. Connect **both** the clock and the active-low reset, in the same bd_apply call. Validation complains about a missing clock but not about a missing reset, so do not wait for an error:
   ```tcl
   connect_bd_net [get_bd_pins /src_a/aclk] [get_bd_pins my_ila/clk]
   connect_bd_net [get_bd_pins /my_rst/peripheral_aresetn] [get_bd_pins my_ila/resetn]
   ```
   Use the clock the streams already use, and the active-low reset (POLARITY=ACTIVE_LOW) of that same clock domain.
5. Validate and save: `validate_bd_design` then `save_bd_design`.

## Pin names on the debug cores

- System ILA (INTERFACE mode): `clk`, `resetn`, `SLOT_0_AXIS`, `SLOT_1_AXIS`, … (one per slot).
- System ILA (NATIVE mode): `clk`, `probe0`, `probe1`, … Set `CONFIG.C_MON_TYPE {NATIVE}`, `CONFIG.C_NUM_OF_PROBES {n}`, `CONFIG.C_PROBE0_WIDTH {w}`.
- Plain ILA 6.2: `clk`, `probe0`, `probe1`, … Set `CONFIG.C_NUM_OF_PROBES {n}` and `CONFIG.C_PROBE0_WIDTH {w}`.
- If unsure, list them after creating the cell: `get_bd_pins -of_objects [get_bd_cells my_ila]` and `get_bd_intf_pins -of_objects [get_bd_cells my_ila]`.

## Mistakes to avoid

- `get_cells`, `get_ports`, `get_pins` are for netlists, not block designs. In a block design use `get_bd_cells`, `get_bd_ports`, `get_bd_pins`, `get_bd_intf_pins`.
- `connect_bd_net` has no `-name` option. Use `-net <existing net>` or give two pins.
- Watching only the first one or two streams when the request names more. One slot per requested stream.
- Leaving `resetn` unconnected because validation did not complain.
- `connect_bd_intf_net -intf_net <net> <slot>` can fail for a monitor slot. Use the master pin form in step 3.
- There is no `DATA_WIDTH`, `CLK_FREQ` or `CLK_SRC` property on the ILA. The width comes from the connected interface.
- An ILA needs a free-running clock. A clock that stops will make the core show "not running" in Hardware Manager.

## After the bitstream: use it in Hardware Manager

1. Build the bitstream (it needs a valid licence for the device). The debug probes file (`.ltx`) is written next to the bitstream.
2. Open Hardware Manager, connect to the board, program the device with the `.bit` and `.ltx`.
3. Set a trigger (for example TVALID == 1 on a slot) and press Run. The waveform shows the captured stream.

Adding the core to the block design does not need synthesis. Building the bitstream does.
