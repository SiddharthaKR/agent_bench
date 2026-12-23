# Compile rtl/*.sv + tb/*.sv with Icarus Verilog and run the simulation.
# Exit 0 only if it compiled, vvp exited cleanly, a PASS line was printed and no FAIL line.
# IVERILOG_BIN: folder with iverilog and vvp. CHECK_TIMEOUT: seconds before the simulation is killed.

proc die {msg} {
    puts "CHECK FAILED: $msg"
    exit 1
}

proc find_tool {name} {
    global env tcl_platform
    set win [expr {$tcl_platform(platform) eq "windows"}]
    set exe [expr {$win ? "$name.exe" : $name}]
    if {[info exists env(IVERILOG_BIN)] && $env(IVERILOG_BIN) ne ""} {
        set path [file join [file normalize $env(IVERILOG_BIN)] $exe]
        if {[file exists $path]} { return $path }
        die "$exe not found in IVERILOG_BIN ($env(IVERILOG_BIN))"
    }
    set found [auto_execok $name]
    if {$found ne ""} { return [lindex $found 0] }
    if {$win && [file exists C:/iverilog/bin/$exe]} { return C:/iverilog/bin/$exe }
    die "$name not found. Install Icarus Verilog, or set IVERILOG_BIN to its bin folder."
}

# Work from this folder with relative paths, so spaces in the path do not matter.
cd [file dirname [file normalize [info script]]]

set rtl [lsort [glob -nocomplain rtl/*.sv]]
set tb  [lsort [glob -nocomplain tb/*.sv]]
if {![llength $rtl]} { die "no RTL files (rtl/*.sv)" }
if {![llength $tb]}  { die "no testbench files (tb/*.sv)" }

# RTL must not print or end the simulation, otherwise it could fake a PASS.
foreach f $rtl {
    set ch [open $f r]
    set src [read $ch]
    close $ch
    regsub -all {//[^\n]*|/\*.*?\*/} $src " " src
    if {[regexp {\$(display|write|strobe|monitor|fdisplay|fwrite|finish|stop|exit)[a-z]*} $src task]} {
        die "$f uses $task, which is not allowed in RTL"
    }
}

set iverilog [find_tool iverilog]
set vvp [find_tool vvp]
file mkdir build
file delete -force build/sim.vvp

# Compile the RTL on its own: a reference to anything in the testbench fails here.
if {[catch {exec $iverilog -g2012 -Wall -Wno-timescale -tnull {*}$rtl 2>@1} out]} {
    puts [string map {"child process exited abnormally" ""} $out]
    die "RTL does not compile on its own"
}
# "tclsh check.tcl lint" stops here. The rtl_lint tool uses it.
if {[lindex $argv 0] eq "lint"} {
    if {$out ne ""} { puts $out }
    puts "LINT DONE: no errors"
    exit 0
}

if {[catch {exec $iverilog -g2012 -Wall -Wno-timescale -o build/sim.vvp {*}$rtl {*}$tb 2>@1} out opts]} {
    puts [string map {"child process exited abnormally" ""} $out]
    die "compile error"
}
if {$out ne ""} { puts $out }

set limit 30
if {[info exists env(CHECK_TIMEOUT)]} { set limit $env(CHECK_TIMEOUT) }

# Run vvp through a pipe with a wall-clock limit: a zero-delay loop in the RTL
# never advances simulation time, so the testbench timeout cannot catch it.
set sim [open |[list $vvp -N build/sim.vvp 2>@1] r]
fconfigure $sim -blocking 0
set log ""
set state running

proc on_data {} {
    global sim log state
    append log [read $sim]
    if {[eof $sim]} {
        set state done
    } elseif {[string length $log] > 1000000} {
        set state flood
    }
}

fileevent $sim readable on_data
set timer [after [expr {int($limit * 1000)}] {set state timeout}]
vwait state
after cancel $timer
fileevent $sim readable {}

if {$state ne "done"} {
    foreach p [pid $sim] {
        if {$tcl_platform(platform) eq "windows"} {
            catch {exec taskkill /F /T /PID $p}
        } else {
            catch {exec kill -9 $p}
        }
    }
    catch {close $sim}
    puts [string range $log 0 2000]
    if {$state eq "flood"} { die "simulation printed too much output and was killed" }
    die "simulation did not finish within $limit seconds and was killed (zero-delay loop in the RTL?)"
}

fconfigure $sim -blocking 1
set failed [catch {close $sim} err]
puts -nonewline $log
if {$failed} { die "simulator exited with an error: $err" }
if {[regexp -line {^FAIL\M} $log]} { die "testbench reported FAIL" }
if {![regexp -line {^PASS\M} $log]} { die "simulation ended without a PASS line" }
puts "CHECK PASSED (simulation only)"
exit 0
