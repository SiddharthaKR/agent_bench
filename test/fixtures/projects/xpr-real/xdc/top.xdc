create_clock -period 10.000 -name sys_clk [get_ports clk_in]
set_property -dict {PACKAGE_PIN G10 IOSTANDARD LVCMOS18} [get_ports clk_in]
set_property -dict {PACKAGE_PIN H10 IOSTANDARD LVCMOS18} [get_ports rst_n]
set_property -dict {PACKAGE_PIN J10 IOSTANDARD LVCMOS18} [get_ports led]
