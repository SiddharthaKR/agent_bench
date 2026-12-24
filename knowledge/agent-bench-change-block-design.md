# Change a block design with bd_info and bd_edit

Use this when: the user asks to add a block, an IP, an ILA, or a connection to a Vivado block design, or to insert a block (such as a register slice or a FIFO) into an existing connection, for example an ILA on an ADC or DAC stream.

日本語キーワード: ブロックデザインの変更, bd_edit, bd_apply, 接続, IP を追加, ILA を接続, ブロックを挿入, レジスタスライス

## Steps

1. Read the design:
   ```
   @tool bd_info
   project: prj/my_project.xpr
   @end
   ```
   Keep its answer open. It lists cells (`/cell  vendor:ip:name:version`), stream groups (streams between the same two blocks, with a `*` path, their clock and reset), clock nets, reset nets, AXI4-Stream nets as `<net>  from <master pin>  to <slave pin>`, and each block's other single wires.
2. Find the IP name with ip_search and its pins and settings with ip_pins and ip_params (see agent-bench-learn-about-ip.md).
3. Write the change as a list for bd_edit, one change per line, using only names you saw in steps 1 and 2:
   - `add <IP name> <new block>`: the IP's name (such as `system_ila`) or its full VLNV.
   - `set <block> <setting> <value>`: a CONFIG setting, with or without `CONFIG.`. A `*` in the setting name (such as `IN*_WIDTH`) sets each matching setting the block has at that line, so put the count line (such as `NUM_PORTS`) first. When the text before the `*` names pins of the block, only the settings whose number a pin has are set; the card lists what was changed and what was left.
   - `connect <pin> <pin, wire or group path> [more...]`: pins as `block/pin`, outside pins as `/name`. A wire name from bd_info stands for its one source. A `*` path (such as `my_ila/SLOT_*_AXIS`) pairs with the paths after it in natural order (2 before 10); the counts must match. Several single wires after one pin all go on one net.
   - `disconnect <pin>`: frees a pin, for example before putting a block into an existing stream.
   ```
   @tool bd_edit
   project: prj/my_project.xpr
   ---
   add system_ila my_ila
   set my_ila C_MON_TYPE INTERFACE
   set my_ila C_NUM_MONITOR_SLOTS 2
   set my_ila C_SLOT_*_INTF_TYPE xilinx.com:interface:axis_rtl:1.0
   connect my_ila/SLOT_*_AXIS /my_src/M_AXIS /my_src2/M_AXIS
   connect my_ila/clk /my_src/aclk
   connect my_ila/resetn /my_rst/peripheral_aresetn
   @end
   ```
   Here `/my_src/M_AXIS` and `/my_src2/M_AXIS` are the "from" pins of the streams in bd_info, `/my_src/aclk` is their clock pin, and `/my_rst/peripheral_aresetn` is the active-low reset of the same clock domain. Watch **every** stream the request names, set C_NUM_MONITOR_SLOTS to that number, and give each slot the stream interface type: without it the slots are AXI slots (`SLOT_0_AXI`), not `SLOT_0_AXIS`. Connect the reset even though validation does not ask for it.
   Put the whole change in **one** bd_edit call: every call starts from the saved design, and a call that failed changed nothing.
4. bd_edit checks every line on a copy and reports every problem at once: a name that matches nothing (with the closest real names), a name that matches two things, group counts that differ, a pin that is already connected, a pin missing on a block the list adds (with that block's count settings), and two interfaces of different types. For different types it names the setting that holds the pin's type, as the exact line to add (`set <block> <setting> <type>`), or says that no setting has it. Changing a type can rename the pin (for example `_AXI` to `_AXIS`), so use the names bd_edit gives back. Fix those lines and call it again with the whole list. If it validates but pins of the new blocks are still open, it says so before asking the user, and names the clock and reset the connected streams use; it never connects them for you.
5. When it works on the copy, the user sees the list and the difference and decides. If the user declines, ask what they want; do not repeat the change.

## Steps to insert a block into an existing connection

日本語キーワード: 既存の接続にブロックを挿入, レジスタスライスを挿入, FIFO を挿入

A stream pin feeds only one other pin. To put a block (an AXI4-Stream register slice `axis_register_slice`, a FIFO `axis_data_fifo`) between two blocks, disconnect the existing connection first, then connect through the new block, all in one list:
```
disconnect /my_dst/S_AXIS
add axis_register_slice my_slice
connect /my_src/M_AXIS my_slice/S_AXIS
connect my_slice/M_AXIS /my_dst/S_AXIS
connect my_slice/aclk /my_src/aclk
connect my_slice/aresetn /my_rst/peripheral_aresetn
```
`/my_src/M_AXIS` and `/my_dst/S_AXIS` are the two ends of the stream in bd_info (`/my_link  from /my_src/M_AXIS  to /my_dst/S_AXIS`). Check the new block's pin names with ip_pins.

## When a list cannot say it: bd_apply

bd_apply takes block design Tcl for what the four kinds of line cannot express. It runs on the same copy, with the same checks, card and backup. See vivado-block-design-tcl.md for its commands:

- Allowed: create_bd_cell, set_property, connect_bd_net, connect_bd_intf_net, get_bd_cells, get_bd_pins, get_bd_intf_pins, get_bd_nets, get_bd_intf_nets, get_bd_ports, delete_bd_objs, puts, set, if, foreach.
- Not allowed or not existing: `then`, `get_nets`, `get_pins`, `get_cells`, `open_project`, `save_bd_design` (bd_apply opens, validates and saves itself).
- Interface pins (AXI, AXI-Stream) go with connect_bd_intf_net and get_bd_intf_pins. Single wires (clock, reset) go with connect_bd_net and get_bd_pins.

## If a name is "not found"

Do not guess a new name. Use the closest names bd_edit gave back, or look it up again:

- A pin of an IP block: `@tool ip_pins` with `name: <ip name>` (the name part of the VLNV in bd_info, such as `system_ila`).
- A stream pin: bd_info, section "AXI4-Stream nets": the "from" pin is the master, the "to" pin is the slave.
- A clock or reset pin: bd_info, sections "Clock nets" and "Reset nets": the "from" pin is the source.
