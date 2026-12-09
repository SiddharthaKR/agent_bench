# Fill the placeholders: <PART> (e.g. xcku5p-ffvb676-2-e), <TOP> (top module name in board/top.sv).
set_param general.maxThreads 4
set root [file dirname [file dirname [file normalize [info script]]]]
set sources [concat [glob -nocomplain [file join $root rtl *.sv]] [glob -nocomplain [file join $root board *.sv]]]
read_verilog -sv $sources
read_xdc [file join $root board board.xdc]
synth_design -top <TOP> -part <PART>
opt_design
place_design
route_design
report_utilization -file utilization.rpt
report_timing_summary -report_unconstrained -file timing.rpt
report_route_status -file route.rpt
report_drc -file drc.rpt

foreach {kind label} {max setup min hold} {
    set paths [get_timing_paths -delay_type $kind -max_paths 1]
    if {[llength $paths] != 1} { error "Missing $label timing path (is the clock constrained in board.xdc?)" }
    set slack [get_property SLACK [lindex $paths 0]]
    if {![string is double -strict $slack] || $slack < 0} { error "$label timing failed ($slack ns)" }
    puts "FACTORY_${label}_SLACK_NS=$slack"
}
write_checkpoint -force routed.dcp
write_bitstream -force design.bit
puts "FACTORY_IMPLEMENTATION_PASS"
