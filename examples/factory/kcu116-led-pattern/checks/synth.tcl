set_param general.maxThreads 4
set root [file dirname [file dirname [file normalize [info script]]]]
read_verilog -sv [list [file join $root rtl led_pattern.sv] [file join $root board top.sv]]
read_xdc [file join $root board board.xdc]
synth_design -top kcu116_led_pattern -part xcku5p-ffvb676-2-e
if {[llength [get_cells -hier -filter {IS_PRIMITIVE}]] == 0} { error "Synthesis produced no logic: the top is empty or its outputs are undriven" }
report_utilization -file synth_utilization.rpt
puts "KCU116_LED_SYNTHESIS_PASS"
