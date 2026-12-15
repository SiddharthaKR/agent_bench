# Board clock, 100 MHz
create_clock -period 10.000 -name sys_clk [get_ports clk_in]
create_generated_clock -name clk_div -source [get_ports clk_in] -divide_by 2 [get_pins u_blink/cnt_reg[0]/Q]

set_property -dict { PACKAGE_PIN W5  IOSTANDARD LVCMOS33 } [get_ports clk_in]
set_property -dict { PACKAGE_PIN U18 IOSTANDARD LVCMOS33 } [get_ports rst_n]
set_property PACKAGE_PIN U16 [get_ports led]
set_property IOSTANDARD LVCMOS33 [get_ports led]
