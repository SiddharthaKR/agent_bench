set_param general.maxThreads 4
set root [file dirname [file dirname [file normalize [info script]]]]
read_verilog -sv [list [file join $root rtl stream_counter.sv] [file join $root scu35 top.sv]]
read_xdc [file join $root scu35 scu35.xdc]
synth_design -top scu35_counter -part xcsu35p-sbvb625-2-e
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
    puts "SCU35_COUNTER_${label}_SLACK_NS=$slack"
}
write_checkpoint -force counter_routed.dcp
write_bitstream -force counter.bit
puts "SCU35_COUNTER_IMPLEMENTATION_PASS"
