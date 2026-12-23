# Learn about a Vivado IP before using it

Use this when: you need an IP's exact name, version (VLNV), pins, interfaces or parameters, or want to know what an IP does.

日本語キーワード: IP を調べる, IP のピン, パラメータ, VLNV, IP カタログ

## Steps

1. Find the IP and its exact VLNV in the installed catalog:
   ```
   @tool ip_search
   query: system_ila
   @end
   ```
   The answer gives `vendor:library:name:version`, for example `xilinx.com:ip:system_ila:1.1`. Use that exact text in create_bd_cell.
2. List its real pins and interfaces:
   ```
   @tool ip_pins
   name: system_ila
   @end
   ```
   Interfaces (such as `SLOT_0_AXIS`, `S_AXI`) connect with connect_bd_intf_net. Single pins (such as `clk`, `resetn`) connect with connect_bd_net. Some pins exist only for some parameter values; ip_pins says which.
3. List the parameters you may need to set:
   ```
   @tool ip_params
   name: system_ila
   filter: SLOT
   @end
   ```
   Set them with `set_property -dict [list CONFIG.<NAME> {<value>}] [get_bd_cells <cell>]`.
4. Read the guide for the IP if there is one: `@tool knowledge_search` with `query: <IP name> ports clocks`.
5. To see how the IP is already used in this design, run bd_info: it lists every cell with its VLNV and its stream connections.

## Common IPs

- System ILA `system_ila`: watch AXI-Stream or AXI interfaces (one slot per interface).
- ILA `ila`: watch plain wires (probe0, probe1, ...).
- RF Data Converter `usp_rf_data_converter`: ADC and DAC tiles; streams `m<tile><block>_axis` (ADC) and `s<tile><block>_axis` (DAC).
- AXI Interconnect / SmartConnect: connect AXI masters and slaves.
- Processor System Reset `proc_sys_reset`: makes synchronous resets for a clock.
