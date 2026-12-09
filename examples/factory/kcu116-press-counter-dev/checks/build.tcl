set_param general.maxThreads 4
set root [file dirname [file dirname [file normalize [info script]]]]
read_verilog -sv [list [file join $root rtl press_counter.sv] [file join $root board top.sv]]
read_xdc [file join $root board board.xdc]
synth_design -top kcu116_press_counter -part xcku5p-ffvb676-2-e
opt_design
place_design
route_design
report_utilization -file utilization.rpt
report_timing_summary -report_unconstrained -file timing.rpt
report_route_status -file route.rpt
report_drc -file drc.rpt

foreach {kind label} {max setup min hold} {
    set paths [get_timing_paths -delay_type $kind -max_paths 1]
    if {[llength $paths] != 1} { error "Missing $label timing path" }
    set slack [get_property SLACK [lindex $paths 0]]
    if {![string is double -strict $slack] || $slack < 0} { error "$label timing failed ($slack ns)" }
    puts "KCU116_${label}_SLACK_NS=$slack"
}
write_checkpoint -force press_counter_routed.dcp
write_bitstream -force press_counter.bit
puts "KCU116_PRESS_IMPLEMENTATION_PASS"
