// GP1: bd_apply's safe interpreter (SAFE_BD_TCL) run in plain tclsh against small stand-ins for Vivado's block design
// commands, so the real Tcl logic is tested without Vivado. Synthetic blocks only (a monitor, a probe core, a switch).
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { propertyText, SAFE_BD_TCL } from "../src/tools/block_design.ts";

const hasTclsh = spawnSync("tclsh", [], { input: "puts ok", windowsHide: true }).stdout?.toString().trim() === "ok";

// Like Vivado 2025.2 (checked on a throwaway design): a name a block does not have only warns and sets nothing; names
// match without regard to case; a rename keeps the object usable.
const STUBS = String.raw`
array set ::props {
  /mon_0 {NAME CLASS VLNV CONFIG.NUM_SLOTS CONFIG.MODE CONFIG.DEPTH}
  /pc_0 {NAME CLASS VLNV CONFIG.NUM_PROBES CONFIG.PROBE0_WIDTH}
  /sw_0 {NAME CLASS VLNV CONFIG.NUM_SI CONFIG.NUM_MI}
  /clk_in {NAME CLASS CONFIG.FREQ_HZ}
}
proc _find {n} { set n [expr {[string match /* $n] ? $n : "/$n"}]; if {[info exists ::props($n)]} { return $n }; return {} }
proc get_bd_cells {args} { if {[lindex $args end] eq "/clk_in"} { return {} }; return [_find [lindex $args end]] }
proc get_bd_ports {args} { set n [lindex $args end]; return [expr {[_find $n] eq "/clk_in" ? "/clk_in" : ""}] }
proc get_property {args} { set o [lindex $args end]; if {[lindex $args end-1] eq "CLASS"} { return [expr {$o eq "/clk_in" ? "bd_port" : [_find $o] ne "" ? "bd_cell" : ""}] }; return {} }
proc list_property {o} { return $::props([_find $o]) }
proc set_property {args} {
  if {[string equal -nocase [lindex $args 0] NAME]} { set o [_find [lindex $args end]]; set ::props(/[lindex $args 1]) $::props($o); unset ::props($o) }
  return [lindex $args end-1]
}
`;

let dir: string;
beforeAll(async () => { dir = await mkdtemp(path.join(os.tmpdir(), "gp1-tcl-")); });
afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

/** Runs each change in a fresh safe interpreter; "ok" or the error text. */
async function run(changes: string[], stubs = STUBS): Promise<string[]> {
	const file = path.join(dir, "case.tcl");
	await writeFile(file, [SAFE_BD_TCL, stubs, ...changes.map((c) => `set s [_ab_safe_interp]\nif {[catch {$s eval {${c}}} e]} { puts "ERR $e" } else { puts ok }\ninterp delete $s`)].join("\n"));
	const r = spawnSync("tclsh", [file], { windowsHide: true, encoding: "utf8" });
	return r.stdout.trim().split(/\r?\n/).map((l) => l.trimEnd());
}

describe.skipIf(!hasTclsh)("GP1b a setting that does not exist fails the trial", () => {
	it("catches a name without CONFIG. and an invented one, and names the CONFIG. form only when it exists", async () => {
		expect(await run([
			"set_property NUM_SLOTS 2 [get_bd_cells mon_0]",
			"set_property CONFIG.CLK_SEL 1 [get_bd_cells mon_0]",
			"set_property -dict [list CONFIG.MODE {A} CONFIG.WIDTH {8}] [get_bd_cells mon_0]",
		])).toEqual([
			"ERR AB_NOPROP NUM_SLOTS | /mon_0 | CONFIG.NUM_SLOTS",
			"ERR AB_NOPROP CONFIG.CLK_SEL | /mon_0 |",
			"ERR AB_NOPROP CONFIG.WIDTH | /mon_0 |",
		]);
	});
	it("accepts the valid forms: -dict on three kinds of block, a lower-case name, a port setting and a rename", async () => {
		expect(await run([
			"set_property -dict [list CONFIG.NUM_SLOTS {2} CONFIG.MODE {B}] [get_bd_cells mon_0]",
			"set c [get_bd_cells pc_0]; set_property -dict [list CONFIG.NUM_PROBES {2} CONFIG.PROBE0_WIDTH {4}] $c",
			"set_property -dict [list CONFIG.NUM_SI {2} CONFIG.NUM_MI {1}] [get_bd_cells sw_0]",
			"set_property config.depth 2048 [get_bd_cells mon_0]",
			"set_property CONFIG.FREQ_HZ 125000000 [get_bd_ports clk_in]",
			"set c [get_bd_cells sw_0]; set_property NAME sw_1 $c",
		])).toEqual(["ok", "ok", "ok", "ok", "ok", "ok"]);
	});
});

describe("GP1b the message", () => {
	it("says the setting had no effect and gives the CONFIG. form, in English and Japanese", () => {
		expect(propertyText("line 1: AB_NOPROP NUM_SLOTS | /mon_0 | CONFIG.NUM_SLOTS", false)).toBe("line 1: set_property NUM_SLOTS had no effect: /mon_0 has no setting of that name, so Vivado set nothing. Use CONFIG.NUM_SLOTS.");
		expect(propertyText("line 1: AB_NOPROP NUM_SLOTS | /mon_0 | CONFIG.NUM_SLOTS", true)).toBe("line 1: set_property NUM_SLOTS は効果がありません: /mon_0 にはこの名前の設定がないため、Vivado は何も設定しませんでした。CONFIG.NUM_SLOTS を使ってください。");
		expect(propertyText("line 2: AB_NOPROP CONFIG.CLK_SEL | /mon_0 |", false)).toBe("line 2: set_property CONFIG.CLK_SEL had no effect: /mon_0 has no setting of that name, so Vivado set nothing. ip_params lists the settings of an IP.");
		expect(propertyText("line 2: AB_NOPROP CONFIG.CLK_SEL | /mon_0 |", true)).toBe("line 2: set_property CONFIG.CLK_SEL は効果がありません: /mon_0 にはこの名前の設定がないため、Vivado は何も設定しませんでした。IP の設定は ip_params で一覧できます。");
		expect(propertyText("line 3: something else", false)).toBe("line 3: something else");
	});
});

// A small stand-in design: a clock generator with locked and an unconnected reset, a reset block, a queue with a stream.
const DESIGN = String.raw`
array set ::cells { /gen_0 v:ip:clkgen:1.0 /rst_0 v:ip:rstblk:1.0 /q_0 v:ip:queue:1.0 }
# pin: dir type left right net
array set ::pins {
  /gen_0/clk_in1 {I clk {} {} /n_in} /gen_0/clk_out1 {O clk {} {} /n_clk} /gen_0/locked {O undef {} {} /n_lock} /gen_0/reset {I rst {} {} {}}
  /rst_0/slowest_sync_clk {I clk {} {} /n_clk} /rst_0/dcm_locked {I undef {} {} /n_lock} /rst_0/peripheral_aresetn {O rst 0 0 /n_rst} /rst_0/ext_reset_in {I rst {} {} /n_ext}
  /q_0/s_axis_aclk {I clk {} {} /n_clk} /q_0/s_axis_aresetn {I rst {} {} /n_rst} /q_0/s_axis_tdata {I undef 7 0 {}} /q_0/count {O data 3 0 {}}
}
array set ::ipins { /q_0/S_AXIS {Slave v:if:axis_rtl:1.0 {}} }
array set ::ports { /sys_clk {I clk /n_in} /ext_rst {I rst /n_ext} }
proc current_bd_design {} { return demo }
proc _g {d p} { return [expr {[dict exists $d $p] ? [dict get $d $p] : ""}] }
proc _v {o p} {
  if {[info exists ::cells($o)]} { return [expr {$p eq "VLNV" ? $::cells($o) : ""}] }
  if {[info exists ::pins($o)]} { lassign $::pins($o) d t l r n; return [_g [dict create DIR $d TYPE $t LEFT $l RIGHT $r NAME [file tail $o] VLNV {}] $p] }
  if {[info exists ::ipins($o)]} { lassign $::ipins($o) m v n; return [_g [dict create MODE $m VLNV $v NAME [file tail $o]] $p] }
  if {[info exists ::ports($o)]} { lassign $::ports($o) d t n; return [_g [dict create DIR $d TYPE $t NAME [file tail $o] VLNV {}] $p] }
  return ""
}
proc _filter {objs f} {
  if {$f eq ""} { return $objs }
  regsub -all {(\w+) == (\w+)} $f {[string equal [_v $o \1] \2]} f
  regsub -all {(\w+) =~ "([^"]*)"} $f {[string match {\2} [_v $o \1]]} f
  set out {}; foreach o $objs { if {[expr [subst -nobackslashes -novariables $f]]} { lappend out $o } }; return $out
}
proc _opts {argv} { set of ""; set f ""; for {set i 0} {$i < [llength $argv]} {incr i} { set a [lindex $argv $i]; if {$a eq "-of_objects"} { set of [lindex $argv [incr i]] } elseif {$a eq "-filter"} { set f [lindex $argv [incr i]] } }; return [list $of $f] }
proc _on {arr of col} { upvar #0 $arr a; set out {}; foreach k [lsort [array names a]] { set v $a($k); if {[info exists ::cells($of)] ? [file dirname $k] eq $of : [lindex $v $col] eq $of} { lappend out $k } }; return $out }
proc get_bd_cells {args} { lassign [_opts $args] of f; return [_filter [lsort [array names ::cells]] $f] }
proc get_bd_pins {args} { lassign [_opts $args] of f; return [_filter [_on ::pins $of 4] $f] }
proc get_bd_intf_pins {args} { lassign [_opts $args] of f; return [_filter [_on ::ipins $of 2] $f] }
proc get_bd_ports {args} { lassign [_opts $args] of f; set out {}; foreach k [array names ::ports] { if {[lindex $::ports($k) 2] eq $of} { lappend out $k } }; return [_filter $out $f] }
proc get_bd_intf_ports {args} { return {} }
proc get_bd_intf_nets {args} { return {} }
proc get_bd_nets {args} {
  lassign [_opts $args] of f
  if {$of eq ""} { set out {}; foreach k [array names ::pins] { set n [lindex $::pins($k) 4]; if {$n ne "" && $n ni $out} { lappend out $n } }; return [lsort $out] }
  if {[info exists ::pins($of)]} { return [lindex $::pins($of) 4] }
  return {}
}
proc get_property {args} { return [_v [lindex $args end] [lindex $args end-1]] }
`;

describe.skipIf(!hasTclsh)("GP1c bd_info lists the other single-wire pins", () => {
	it("shows a clock generator's locked output and an open reset input; leaves out bus members and pins shown as clocks or resets", async () => {
		const { BD_INFO_TCL } = await import("../src/command-presets.ts");
		const work = await mkdtemp(path.join(dir, "info-"));
		await writeFile(path.join(work, "info.tcl"), `${DESIGN}\n${BD_INFO_TCL}\n`);
		const r = spawnSync("tclsh", ["info.tcl"], { cwd: work, windowsHide: true, encoding: "utf8" });
		expect(r.stderr).toBe("");
		const report = (await import("node:fs")).readFileSync(path.join(work, "reports/bd_info.txt"), "utf8");
		const section = report.slice(report.indexOf("== Other single-wire pins"));
		expect(section.trim().split(/\r?\n/)).toEqual([
			"== Other single-wire pins (per block: width, direction, net)",
			"/gen_0",
			"  locked [1] o -> /n_lock",
			"  not connected: reset [1] i",
			"/q_0",
			"  not connected: count [4] o",
			"/rst_0",
			"  dcm_locked [1] i -> /n_lock",
		]);
	});
});

// GP1c follow-up: bd_info names each pin's net, and the model then passes the net itself to connect_bd_net, which Vivado
// 2025.2 refuses (BD 41-701). A pin or port already on that net does the same and keeps the net (checked in Vivado).
const NET_STUBS = String.raw`
proc _abs {n} { return [expr {[string match /* $n] ? $n : "/$n"}] }
proc _of {args} { return [expr {[lindex $args end-1] eq "-of_objects" ? [lindex $args end] : ""}] }
proc get_bd_nets {args} { set n [_abs [lindex $args end]]; return [expr {$n in {/gen_ready /in_net /empty_net} ? $n : ""}] }
proc get_bd_pins {args} {
  set of [_of {*}$args]
  if {$of ne ""} { return [expr {$of eq "/gen_ready" ? "/gen_0/ready /q_0/stall" : ""}] }
  set n [_abs [lindex $args end]]; return [expr {$n in {/gen_0/ready /q_0/stall /mon/probe0 /mon/probe1} ? $n : ""}]
}
proc get_bd_ports {args} { set of [_of {*}$args]; return [expr {$of eq "/in_net" ? "/data_in" : ""}] }
proc get_bd_intf_pins {args} { return {} }
proc get_bd_intf_ports {args} { return {} }
proc get_bd_cells {args} { return {} }
proc get_property {args} {
  set o [lindex $args end]
  if {[lindex $args end-1] ne "CLASS"} { return {} }
  if {$o in {/gen_ready /in_net /empty_net}} { return bd_net }
  if {[string match /*/* $o]} { return bd_pin }
  return {}
}
proc connect_bd_net {args} { puts "CONNECT $args"; return /net }
`;

describe.skipIf(!hasTclsh)("GP1c follow-up a net passed to connect_bd_net", () => {
	it("joins the net through a pin or port already on it; other forms are passed on as written", async () => {
		expect(await run([
			"connect_bd_net [get_bd_pins mon/probe0] [get_bd_nets /gen_ready]",
			"connect_bd_net [get_bd_pins mon/probe1] [get_bd_nets in_net]",
			"connect_bd_net [get_bd_pins mon/probe0] [get_bd_pins q_0/stall]",
			"connect_bd_net -net gen_ready [get_bd_pins mon/probe0]",
			"connect_bd_net [get_bd_pins mon/probe0] [get_bd_nets /empty_net]",
		], NET_STUBS)).toEqual([
			"CONNECT /mon/probe0 /gen_0/ready", "ok",
			"CONNECT /mon/probe1 /data_in", "ok",
			"CONNECT /mon/probe0 /q_0/stall", "ok",
			"CONNECT -net gen_ready /mon/probe0", "ok",
			"CONNECT /mon/probe0 /empty_net", "ok",
		]);
	});
});
