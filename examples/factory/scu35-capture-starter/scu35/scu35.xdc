# Pin mapping from the installed AMD SCU35 v1.0 board definition (part0_pins.xml).
set_property PACKAGE_PIN F23 [get_ports clk_p]
set_property PACKAGE_PIN E23 [get_ports clk_n]
set_property IOSTANDARD LVDS [get_ports {clk_p clk_n}]
set_property PACKAGE_PIN AB17 [get_ports {sw[0]}]
set_property PACKAGE_PIN AA17 [get_ports {sw[1]}]
set_property PACKAGE_PIN AB20 [get_ports {sw[2]}]
set_property PACKAGE_PIN W22 [get_ports {led[0]}]
set_property PACKAGE_PIN V18 [get_ports {led[1]}]
set_property PACKAGE_PIN W20 [get_ports {led[2]}]
set_property PACKAGE_PIN V20 [get_ports {led[3]}]
set_property IOSTANDARD LVCMOS33 [get_ports {sw[*] led[*]}]
create_clock -name sys_clk -period 10.000 [get_ports clk_p]

# Switches feed only the first synchronizer stage. LEDs have no external clock.
set_false_path -from [get_ports {sw[*]}]
set_false_path -to [get_ports {led[*]}]
