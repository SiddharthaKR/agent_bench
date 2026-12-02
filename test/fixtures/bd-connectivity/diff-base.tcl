# Baseline generic AXI block design for diffBlockDesigns tests
proc create_root_design { parentCell } {
  create_bd_port -dir I -type clk -freq_hz 100000000 sys_clk

  set ps [ create_bd_cell -type ip -vlnv generic:ip:processing_system:1.0 ps ]
  set clk_wiz_0 [ create_bd_cell -type ip -vlnv generic:ip:clk_wiz:1.0 clk_wiz_0 ]
  set rst_0 [ create_bd_cell -type ip -vlnv generic:ip:proc_sys_reset:1.0 rst_0 ]

  set smartconnect_0 [ create_bd_cell -type ip -vlnv generic:ip:smartconnect:1.0 smartconnect_0 ]
  set_property -dict [ list \
    CONFIG.NUM_SI {1} \
    CONFIG.NUM_MI {2} \
  ] $smartconnect_0

  set axi_gpio_0 [ create_bd_cell -type ip -vlnv generic:ip:axi_gpio:2.0 axi_gpio_0 ]
  set_property -dict [ list \
    CONFIG.C_GPIO_WIDTH {4} \
  ] $axi_gpio_0

  set old_timer_0 [ create_bd_cell -type ip -vlnv generic:ip:axi_timer:2.0 old_timer_0 ]

  connect_bd_net -net sys_clk_1 [get_bd_ports sys_clk] [get_bd_pins clk_wiz_0/clk_in1]
  connect_bd_net -net clk_100 \
    [get_bd_pins clk_wiz_0/clk_out1] \
    [get_bd_pins ps/M_AXI_GP0_ACLK] \
    [get_bd_pins rst_0/slowest_sync_clk] \
    [get_bd_pins smartconnect_0/aclk] \
    [get_bd_pins axi_gpio_0/s_axi_aclk] \
    [get_bd_pins old_timer_0/s_axi_aclk]

  connect_bd_net -net ps_rst_n [get_bd_pins ps/FCLK_RESET0_N] [get_bd_pins rst_0/ext_reset_in]
  connect_bd_net -net rst_100_n \
    [get_bd_pins rst_0/peripheral_aresetn] \
    [get_bd_pins smartconnect_0/aresetn] \
    [get_bd_pins axi_gpio_0/s_axi_aresetn] \
    [get_bd_pins old_timer_0/s_axi_aresetn]

  connect_bd_intf_net -intf_net ps_M_AXI_GP0 [get_bd_intf_pins ps/M_AXI_GP0] [get_bd_intf_pins smartconnect_0/S00_AXI]
  connect_bd_intf_net -intf_net sc_M00_AXI [get_bd_intf_pins smartconnect_0/M00_AXI] [get_bd_intf_pins axi_gpio_0/S_AXI]
  connect_bd_intf_net -intf_net sc_M01_AXI [get_bd_intf_pins smartconnect_0/M01_AXI] [get_bd_intf_pins old_timer_0/S_AXI]

  assign_bd_address -offset 0x40000000 -range 0x00010000 -target_address_space [get_bd_addr_spaces ps/Data] [get_bd_addr_segs axi_gpio_0/S_AXI/Reg] -force
  assign_bd_address -offset 0x40010000 -range 0x00010000 -target_address_space [get_bd_addr_spaces ps/Data] [get_bd_addr_segs old_timer_0/S_AXI/Reg] -force
}

create_root_design ""
