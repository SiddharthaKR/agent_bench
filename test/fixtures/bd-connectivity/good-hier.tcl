# Valid hierarchical block design exercising write_bd_tcl hierarchy patterns

proc create_hier_cell_leaf { parentCell nameHier } {
  if { $parentCell eq "" || $nameHier eq "" } {
    return
  }
  set parentObj [get_bd_cells $parentCell]
  if { $parentObj == "" } {
    return
  }
  set parentType [get_property TYPE $parentObj]
  if { $parentType ne "hier" } {
    return
  }

  set oldCurInst [current_bd_instance .]
  current_bd_instance $parentObj

  set hier_obj [create_bd_cell -type hier $nameHier]
  current_bd_instance $hier_obj

  create_bd_intf_pin -mode Slave -vlnv generic:interface:aximm_rtl:1.0 S_AXI
  create_bd_pin -dir I -type clk aclk
  create_bd_pin -dir I -type rst aresetn

  set gpio_0 [ create_bd_cell -type ip -vlnv generic:ip:axi_gpio:2.0 gpio_0 ]
  set_property -dict [ list \
    CONFIG.C_ALL_OUTPUTS {1} \
    CONFIG.C_GPIO_WIDTH {8} \
  ] $gpio_0

  connect_bd_intf_net -intf_net S_AXI_1 [get_bd_intf_pins S_AXI] [get_bd_intf_pins gpio_0/S_AXI]
  connect_bd_net -net aclk_1 [get_bd_pins aclk] [get_bd_pins gpio_0/s_axi_aclk]
  connect_bd_net -net aresetn_1 [get_bd_pins aresetn] [get_bd_pins gpio_0/s_axi_aresetn]

  current_bd_instance $oldCurInst
}

proc create_hier_cell_subsys { parentCell nameHier } {
  if { $parentCell eq "" || $nameHier eq "" } {
    return
  }
  set parentObj [get_bd_cells $parentCell]
  if { $parentObj == "" } {
    return
  }
  set parentType [get_property TYPE $parentObj]
  if { $parentType ne "hier" } {
    return
  }

  set oldCurInst [current_bd_instance .]
  current_bd_instance $parentObj

  set hier_obj [create_bd_cell -type hier $nameHier]
  current_bd_instance $hier_obj

  create_bd_intf_pin -mode Slave -vlnv generic:interface:aximm_rtl:1.0 S_AXI
  create_bd_pin -dir I -type clk s_axi_aclk
  create_bd_pin -dir I -type rst s_axi_aresetn

  set ic_0 [ create_bd_cell -type ip -vlnv generic:ip:smartconnect:1.0 ic_0 ]
  set_property -dict [ list \
    CONFIG.NUM_SI {1} \
    CONFIG.NUM_MI {3} \
  ] $ic_0

  create_hier_cell_leaf $hier_obj ch_a
  create_hier_cell_leaf $hier_obj ch_b

  set hls_0 [ create_bd_cell -type ip -vlnv generic:ip:custom_hls_ip:1.0 hls_0 ]
  set_property CONFIG.ASSOCIATED_BUSIF {S_AXI} [get_bd_pins hls_0/ap_clk]

  connect_bd_intf_net -intf_net Conn1 [get_bd_intf_pins S_AXI] [get_bd_intf_pins ic_0/S00_AXI]
  connect_bd_intf_net -intf_net ic_M00 [get_bd_intf_pins ic_0/M00_AXI] [get_bd_intf_pins ch_a/S_AXI]
  connect_bd_intf_net -intf_net ic_M01 [get_bd_intf_pins ic_0/M01_AXI] [get_bd_intf_pins ch_b/S_AXI]
  connect_bd_intf_net -intf_net ic_M02 [get_bd_intf_pins ic_0/M02_AXI] [get_bd_intf_pins hls_0/S_AXI]

  connect_bd_net -net aclk_1 \
    [get_bd_pins s_axi_aclk] \
    [get_bd_pins ic_0/aclk] \
    [get_bd_pins ch_a/aclk] \
    [get_bd_pins ch_b/aclk] \
    [get_bd_pins hls_0/ap_clk]
  connect_bd_net -net aresetn_1 \
    [get_bd_pins s_axi_aresetn] \
    [get_bd_pins ic_0/aresetn] \
    [get_bd_pins ch_a/aresetn] \
    [get_bd_pins ch_b/aresetn] \
    [get_bd_pins hls_0/ap_rst_n]

  current_bd_instance $oldCurInst
}

proc create_root_design { parentCell } {
  if { $parentCell eq "" } {
    set parentCell [get_bd_cells /]
  }
  set parentObj [get_bd_cells $parentCell]
  if { $parentObj == "" } {
    return
  }
  set parentType [get_property TYPE $parentObj]
  if { $parentType ne "hier" } {
    return
  }

  set oldCurInst [current_bd_instance .]
  current_bd_instance $parentObj

  create_bd_port -dir I -type clk -freq_hz 100000000 sys_clk
  set ps [ create_bd_cell -type ip -vlnv generic:ip:processing_system:1.0 ps ]
  set clk_wiz_0 [ create_bd_cell -type ip -vlnv generic:ip:clk_wiz:1.0 clk_wiz_0 ]
  set rst_0 [ create_bd_cell -type ip -vlnv generic:ip:proc_sys_reset:1.0 rst_0 ]

  create_hier_cell_subsys [current_bd_instance .] subsys

  connect_bd_net -net sys_clk_1 [get_bd_ports sys_clk] [get_bd_pins clk_wiz_0/clk_in1]
  connect_bd_net -net clk_100 \
    [get_bd_pins clk_wiz_0/clk_out1] \
    [get_bd_pins ps/M_AXI_GP0_ACLK] \
    [get_bd_pins rst_0/slowest_sync_clk] \
    [get_bd_pins subsys/s_axi_aclk]

  connect_bd_net -net ps_rst_n [get_bd_pins ps/FCLK_RESET0_N] [get_bd_pins rst_0/ext_reset_in]
  connect_bd_net -net rst_100_n \
    [get_bd_pins rst_0/peripheral_aresetn] \
    [get_bd_pins subsys/s_axi_aresetn]

  connect_bd_intf_net -intf_net ps_M_AXI_GP0 \
    [get_bd_intf_pins ps/M_AXI_GP0] \
    [get_bd_intf_pins subsys/S_AXI]

  assign_bd_address -offset 0x40000000 -range 0x00010000 -target_address_space [get_bd_addr_spaces ps/Data] [get_bd_addr_segs subsys/ch_a/gpio_0/S_AXI/Reg] -force
  assign_bd_address -offset 0x40010000 -range 0x00010000 -target_address_space [get_bd_addr_spaces ps/Data] [get_bd_addr_segs subsys/ch_b/gpio_0/S_AXI/Reg] -force
  assign_bd_address -offset 0x40020000 -range 0x00010000 -target_address_space [get_bd_addr_spaces ps/Data] [get_bd_addr_segs subsys/hls_0/S_AXI/Reg] -force

  current_bd_instance $oldCurInst
}

create_root_design ""
