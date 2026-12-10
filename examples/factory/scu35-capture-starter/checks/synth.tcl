set_param general.maxThreads 4
set root [file dirname [file dirname [file normalize [info script]]]]
read_verilog -sv [list [file join $root rtl stream_capture.sv] [file join $root rtl stream_counter.sv] [file join $root scu35 top.sv]]
read_xdc [file join $root scu35 scu35.xdc]
synth_design -top scu35_counter -part xcsu35p-sbvb625-2-e
set block_rams [get_cells -hier -filter {REF_NAME =~ RAMB*}]
if {[llength $block_rams] == 0} { error "Capture payload store did not infer block RAM" }
puts "SCU35_CAPTURE_BLOCK_RAMS=[llength $block_rams]"
report_utilization -file synth_utilization.rpt
puts "SCU35_CAPTURE_SYNTHESIS_PASS"
