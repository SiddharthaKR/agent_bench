# Broken hierarchical clocking: clock-domain mismatch across a hierarchy boundary

proc create_hier_cell_periph { parentCell nameHier } {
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

  connect_bd_intf_net -intf_net S_AXI_1 [get_bd_intf_pins S_AXI] [get_bd_intf_pins gpio_0/S_AXI]
  connect_bd_net -net aclk_1 [get_bd_pins aclk] [get_bd_pins gpio_0/s_axi_aclk]
  connect_bd_net -net aresetn_1 [get_bd_pins aresetn] [get_bd_pins gpio_0/s_axi_aresetn]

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

  create_bd_port -dir I -type clk sys_clk
  set ps [ create_bd_cell -type ip -vlnv generic:ip:processing_system:1.0 ps ]
  set clk_wiz_0 [ create_bd_cell -type ip -vlnv generic:ip:clk_wiz:1.0 clk_wiz_0 ]
  set rst_100 [ create_bd_cell -type ip -vlnv generic:ip:proc_sys_reset:1.0 rst_100 ]
  set rst_200 [ create_bd_cell -type ip -vlnv generic:ip:proc_sys_reset:1.0 rst_200 ]
  set smartconnect_0 [ create_bd_cell -type ip -vlnv generic:ip:smartconnect:1.0 smartconnect_0 ]
  set_property -dict [list CONFIG.NUM_SI {1} CONFIG.NUM_MI {1}] $smartconnect_0

  create_hier_cell_periph [current_bd_instance .] periph

  connect_bd_net -net sys_clk_1 [get_bd_ports sys_clk] [get_bd_pins clk_wiz_0/clk_in1]
  connect_bd_net -net clk_100 \
    [get_bd_pins clk_wiz_0/clk_out1] \
    [get_bd_pins ps/M_AXI_GP0_ACLK] \
    [get_bd_pins rst_100/slowest_sync_clk] \
    [get_bd_pins smartconnect_0/aclk]

  # periph/gpio_0 is driven by clk_200 across the hierarchy boundary without a clock converter
  connect_bd_net -net clk_200 \
    [get_bd_pins clk_wiz_0/clk_out2] \
    [get_bd_pins rst_200/slowest_sync_clk] \
    [get_bd_pins periph/aclk]

  connect_bd_net -net ps_rst_n \
    [get_bd_pins ps/FCLK_RESET0_N] \
    [get_bd_pins rst_100/ext_reset_in] \
    [get_bd_pins rst_200/ext_reset_in]
  connect_bd_net -net rst_100_n [get_bd_pins rst_100/peripheral_aresetn] [get_bd_pins smartconnect_0/aresetn]
  connect_bd_net -net rst_200_n [get_bd_pins rst_200/peripheral_aresetn] [get_bd_pins periph/aresetn]

  connect_bd_intf_net [get_bd_intf_pins ps/M_AXI_GP0] [get_bd_intf_pins smartconnect_0/S00_AXI]
  connect_bd_intf_net [get_bd_intf_pins smartconnect_0/M00_AXI] [get_bd_intf_pins periph/S_AXI]

  assign_bd_address -offset 0x40000000 -range 0x00010000 -target_address_space [get_bd_addr_spaces ps/Data] [get_bd_addr_segs periph/gpio_0/S_AXI/Reg] -force

  current_bd_instance $oldCurInst
}

create_root_design ""
