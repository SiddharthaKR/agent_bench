if {$argc != 1} {
    error "Pass the path to the verified stream_counter.sv as the only Tcl argument."
}
set board_dir [file dirname [file normalize [info script]]]
set counter [file normalize [lindex $argv 0]]

read_verilog -sv [list $counter [file join $board_dir top.sv]]
read_xdc [file join $board_dir scu35.xdc]
synth_design -top scu35_counter -part xcsu35p-sbvb625-2-e
opt_design
place_design
route_design

report_utilization -file utilization.rpt
report_timing_summary -report_unconstrained -file timing.rpt
report_drc -file drc.rpt
report_route_status -file route.rpt

foreach {kind label} {max setup min hold} {
    set paths [get_timing_paths -delay_type $kind -max_paths 1]
    if {[llength $paths] != 1} {
        error "No timed $label path found"
    }
    set slack [get_property SLACK [lindex $paths 0]]
    if {![string is double -strict $slack] || $slack < 0} {
        error "$label timing failed ($slack ns)"
    }
    puts [format "SCU35_%s_SLACK_NS=%s" $label $slack]
}

write_checkpoint -force scu35_counter_routed.dcp
write_bitstream -force scu35_counter.bit
puts "SCU35_IMPLEMENTATION_PASS"
