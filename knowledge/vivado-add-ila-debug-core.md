# Add an ILA debug core to a Vivado block design

Use this when: the user asks to add an ILA, a debug core, a logic analyzer, or to probe or monitor signals or AXI-Stream connections in a block design.

日本語キーワード: ILA の追加, デバッグコア, ロジックアナライザ, 信号の観測, モニター, プローブ

## Which core should I use?

- To watch AXI-Stream, AXI4 or AXI4-Lite connections: use **System ILA**, VLNV `xilinx.com:ip:system_ila:1.1`. It has one monitor slot per interface.
- To watch plain wires or buses (native signals): use System ILA in NATIVE mode, or the plain ILA `xilinx.com:ip:ila:6.2`.
- One debug core per clock domain. All signals on one core must use the same clock.
- The exact version may differ in your Vivado release. Check it with: `get_ipdefs -filter {NAME == system_ila}` (or use ip_search).

## Steps for AXI-Stream connections (System ILA)

1. Read the design first with bd_info: its cells, stream groups and AXI-Stream nets, with the clock and reset each group uses. Never guess names.
2. Decide which streams to watch: **every** stream the request names, not a sample. "The ADC streams" means all ADC streams in the design's stream list, so count them. A System ILA has up to 16 slots (ip_params shows `C_NUM_MONITOR_SLOTS = 1 (0 to 16)`); for more streams, add a second core.
3. Write one bd_edit list: the core with one slot per stream, each slot on the stream's **master** ("from") pin. The stream keeps working; the ILA only listens. Set C_NUM_MONITOR_SLOTS to how many streams there are, then give the slots their interface type with one `set` line whose setting name has a `*` (it covers the slots the core has after the count is set). This example watches three streams; change the count and the stream paths for yours:
   ```
   add system_ila my_ila
   set my_ila C_MON_TYPE INTERFACE
   set my_ila C_NUM_MONITOR_SLOTS 3
   set my_ila C_SLOT_*_INTF_TYPE xilinx.com:interface:axis_rtl:1.0
   connect my_ila/SLOT_*_AXIS /src_a/M_AXIS /src_b/M_AXIS /src_c/M_AXIS
   connect my_ila/clk /src_a/aclk
   connect my_ila/resetn /my_rst/peripheral_aresetn
   ```
   When the streams form one group in bd_info, its `*` path can stand for all of them: `connect my_ila/SLOT_*_AXIS /src_*/M_AXIS`.
4. Connect **both** the clock and the active-low reset, in the same list. Validation complains about a missing clock but not about a missing reset, so do not wait for an error. Use the clock the streams already use, and the active-low reset (POLARITY=ACTIVE_LOW) of that same clock domain; bd_info's stream groups name them.
5. bd_edit validates and saves after the user approves; do not add those steps.

## Pin names on the debug cores

- System ILA (INTERFACE mode): `clk`, `resetn`, `SLOT_0_AXIS`, `SLOT_1_AXIS`, … (one per slot).
- System ILA (NATIVE mode): `clk`, `probe0`, `probe1`, … Set `CONFIG.C_MON_TYPE {NATIVE}`, `CONFIG.C_NUM_OF_PROBES {n}`, `CONFIG.C_PROBE0_WIDTH {w}`.
- Plain ILA 6.2: `clk`, `probe0`, `probe1`, … Set `CONFIG.C_NUM_OF_PROBES {n}` and `CONFIG.C_PROBE0_WIDTH {w}`.
- If unsure, use ip_pins, or connect with your best name: bd_edit answers a wrong pin of a new block with the block's real pins.

## Mistakes to avoid

- `get_cells`, `get_ports`, `get_pins` are for netlists, not block designs. In a block design use `get_bd_cells`, `get_bd_ports`, `get_bd_pins`, `get_bd_intf_pins`.
- `connect_bd_net` has no `-name` option. Use `-net <existing net>` or give two pins.
- Watching only the first one or two streams when the request names more. One slot per requested stream.
- Leaving `resetn` unconnected because validation did not complain.
- Connecting a slot to the stream's net or slave pin. Use the master ("from") pin, as in step 3.
- There is no `DATA_WIDTH`, `CLK_FREQ` or `CLK_SRC` property on the ILA. The width comes from the connected interface.
- An ILA needs a free-running clock. A clock that stops will make the core show "not running" in Hardware Manager.

## After the bitstream: use it in Hardware Manager

1. Build the bitstream (it needs a valid licence for the device). The debug probes file (`.ltx`) is written next to the bitstream.
2. Open Hardware Manager, connect to the board, program the device with the `.bit` and `.ltx`.
3. Set a trigger (for example TVALID == 1 on a slot) and press Run. The waveform shows the captured stream.

Adding the core to the block design does not need synthesis. Building the bitstream does.
