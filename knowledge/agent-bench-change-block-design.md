# Change a block design with bd_info and bd_apply

Use this when: the user asks to add a block, an IP, an ILA, or a connection to a Vivado block design, or to insert a block (such as a register slice or a FIFO) into an existing connection, for example an ILA on an ADC or DAC stream.

日本語キーワード: ブロックデザインの変更, bd_apply, 接続, IP を追加, ILA を接続, ブロックを挿入, レジスタスライス

## Steps

1. Read the design:
   ```
   @tool bd_info
   project: prj/my_project.xpr
   @end
   ```
   Keep its answer open. It lists cells (`/cell  vendor:ip:name:version`), clock nets, reset nets and AXI4-Stream nets as `<net>  from <master pin>  to <slave pin>`.
2. Find the IP VLNV with ip_search and its pins with ip_pins (see agent-bench-learn-about-ip.md).
3. Write bd_apply Tcl that uses only names you saw in steps 1 and 2. Copy pin paths exactly, for example `/my_src/M_AXIS`.
   ```
   @tool bd_apply
   project: prj/my_project.xpr
   ---
   set ila [create_bd_cell -type ip -vlnv xilinx.com:ip:system_ila:1.1 my_ila]
   set_property -dict [list CONFIG.C_MON_TYPE {INTERFACE} CONFIG.C_NUM_MONITOR_SLOTS {2} CONFIG.C_SLOT_0_INTF_TYPE {xilinx.com:interface:axis_rtl:1.0} CONFIG.C_SLOT_1_INTF_TYPE {xilinx.com:interface:axis_rtl:1.0}] $ila
   connect_bd_intf_net [get_bd_intf_pins /my_src/M_AXIS] [get_bd_intf_pins my_ila/SLOT_0_AXIS]
   connect_bd_intf_net [get_bd_intf_pins /my_src2/M_AXIS] [get_bd_intf_pins my_ila/SLOT_1_AXIS]
   connect_bd_net [get_bd_pins /my_src/aclk] [get_bd_pins my_ila/clk]
   connect_bd_net [get_bd_pins /my_rst/peripheral_aresetn] [get_bd_pins my_ila/resetn]
   @end
   ```
   Here `/my_src/M_AXIS` and `/my_src2/M_AXIS` are the "from" pins of the streams in bd_info, `/my_src/aclk` is their clock pin, and `/my_rst/peripheral_aresetn` is the active-low reset of the same clock domain. Watch **every** stream the request names: one slot type and one connect line per stream, and set C_NUM_MONITOR_SLOTS to that number. Connect the reset even though validation does not ask for it.
   Put the whole change in **one** bd_apply call: every call starts from the saved design, and a call that failed changed nothing.
4. bd_apply tries the Tcl on a copy. If it fails, nothing is changed. Read the error, fix that line, call bd_apply again. If it validates but pins of the new blocks are still unconnected, bd_apply tells you before asking the user: connect the ones the block needs (clock, reset) and call it again with the whole change.
5. When it works on the copy, the user sees the difference and decides. If the user declines, ask what they want; do not repeat the change.

## Steps to insert a block into an existing connection

日本語キーワード: 既存の接続にブロックを挿入, レジスタスライスを挿入, FIFO を挿入

A stream pin feeds only one other pin. To put a block (an AXI4-Stream register slice `axis_register_slice`, a FIFO `axis_data_fifo`) between two blocks, remove the existing connection first, then connect through the new block, all in one bd_apply call:
```tcl
delete_bd_objs [get_bd_intf_nets /my_link]
set rs [create_bd_cell -type ip -vlnv xilinx.com:ip:axis_register_slice:1.1 my_slice]
connect_bd_intf_net [get_bd_intf_pins /my_src/M_AXIS] [get_bd_intf_pins my_slice/S_AXIS]
connect_bd_intf_net [get_bd_intf_pins my_slice/M_AXIS] [get_bd_intf_pins /my_dst/S_AXIS]
connect_bd_net [get_bd_pins /my_src/aclk] [get_bd_pins my_slice/aclk]
connect_bd_net [get_bd_pins /my_rst/peripheral_aresetn] [get_bd_pins my_slice/aresetn]
```
`/my_link` is the stream's net in bd_info (`/my_link  from /my_src/M_AXIS  to /my_dst/S_AXIS`). Check the new block's pin names with ip_pins.

## Rules for the Tcl

- Allowed: create_bd_cell, set_property, connect_bd_net, connect_bd_intf_net, get_bd_cells, get_bd_pins, get_bd_intf_pins, get_bd_nets, get_bd_intf_nets, get_bd_ports, delete_bd_objs, puts, set, if, foreach.
- Not allowed or not existing: `then`, `get_nets`, `get_pins`, `get_cells`, `open_project`, `save_bd_design` (bd_apply opens, validates and saves itself).
- connect_bd_net and connect_bd_intf_net take two objects (or `-net <net> <pin>`). They have no `-to`, `-object` or `-name` options.
- Interface pins (AXI, AXI-Stream) go with connect_bd_intf_net and get_bd_intf_pins. Single wires (clock, reset) go with connect_bd_net and get_bd_pins.
- A net name is not a pin. `/stream_a` from bd_info is a net; connect to its "from" pin instead.

## If a name is "not found"

Do not guess a new name. Look it up again:

- A pin of an IP block: `@tool ip_pins` with `name: <ip name>` (the name part of the VLNV in bd_info, such as `system_ila`).
- A stream pin: bd_info, section "AXI4-Stream nets": the "from" pin is the master, the "to" pin is the slave.
- A clock or reset pin: bd_info, sections "Clock nets" and "Reset nets": the "from" pin is the source.

Then write the Tcl again with the exact names.
