// Built-in Vivado and Vitis HLS Tcl command presets; used by project.ts and /api/project-commands.
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { resolveProjectFile } from "./wave/vcd.ts";

/** Classic `vitis_hls` when present; otherwise unified `vitis-run` (2025.x ships no vitis_hls launcher). */
export function chooseHlsLauncher(has: (command: string) => boolean): string {
	// vitis_hls was removed in Vitis 2025.2, while vitis-run exists since 2023.2. Use vitis_hls only where it is installed.
	return has("vitis_hls") ? "vitis_hls -f" : "vitis-run --mode hls --tcl";
}

function onPath(command: string): boolean {
	const exts = process.platform === "win32" ? ["", ".bat", ".cmd", ".exe"] : [""];
	return (process.env.PATH ?? "").split(path.delimiter).some((dir) => dir && exts.some((ext) => existsSync(path.join(dir, command + ext))));
}

export const hlsLauncher = chooseHlsLauncher(onPath);

interface PresetDefinition {
	label: string;
	body: string;
}

/**
 * The pins of a block that are single wires, not members of one of its interfaces (SLOT_0_AXI_araddr of SLOT_0_AXI,
 * s_axis_tdata of S_AXIS), ignoring case. Shared by bd_info's report and bd_apply's safe interpreter.
 */
export const SINGLE_WIRE_TCL = String.raw`proc _ab_single {pins intfs} {
  set out {}
  foreach p $pins {
    set t [file tail $p]; set member 0
    foreach i $intfs { if {[string first [string tolower "[file tail $i]_"] [string tolower $t]] == 0} { set member 1; break } }
    if {!$member} { lappend out $p }
  }
  return $out
}`;

const PRESET_DEFINITIONS: Record<string, PresetDefinition> = {
	bd_image: { label: "Export block design SVG", body: "write_bd_layout -force -format svg bd.svg" },
	bd_tcl: { label: "Export block design Tcl", body: "file mkdir bd\nwrite_bd_tcl -force bd/design_1.tcl" },
	// A short text view of the design for an agent or a person, instead of reading the .bd JSON.
	bd_info: {
		label: "Summarize block design (cells, debug cores, clocks, resets, streams)",
		body: String.raw`file mkdir reports
set ::_info {}
proc _p {s} { lappend ::_info $s; puts $s }
proc _width {p} {
  set l [get_property -quiet LEFT $p]; set r [get_property -quiet RIGHT $p]
  if {$l eq "" || $r eq ""} { return 1 }
  return [expr {abs($l - $r) + 1}]
}
proc _driver {n} {
  return [join [concat [get_bd_pins -quiet -of_objects $n -filter {DIR == O}] [get_bd_ports -quiet -of_objects $n -filter {DIR == I}]] {, }]
}
${SINGLE_WIRE_TCL}
set ::_listed {}
proc _others {objs self} {
  set out {}
  foreach o $objs { if {$o ne $self} { lappend out $o } }
  return [join $out {, }]
}
_p "Block design: [current_bd_design]"
_p "== Cells"
foreach c [lsort [get_bd_cells -hierarchical -quiet]] {
  set v [get_property VLNV $c]
  if {$v eq ""} { set v "(hierarchy)" }
  _p "$c  $v"
}
_p "== Debug cores (ILA, VIO) and what they connect to"
foreach c [lsort [get_bd_cells -hierarchical -quiet -filter {VLNV =~ "*:system_ila:*" || VLNV =~ "*:ila:*" || VLNV =~ "*:vio:*"}]] {
  _p "$c  [get_property VLNV $c]"
  foreach k {C_MON_TYPE C_NUM_MONITOR_SLOTS C_NUM_OF_PROBES C_DATA_DEPTH C_NUM_PROBE_IN C_NUM_PROBE_OUT} {
    set val [get_property -quiet CONFIG.$k $c]
    if {$val ne ""} { _p "  $k = $val" }
  }
  foreach ip [lsort [get_bd_intf_pins -quiet -of_objects $c]] {
    set n [get_bd_intf_nets -quiet -of_objects $ip]
    if {$n ne ""} { _p "  [get_property NAME $ip] <- $n ([_others [concat [get_bd_intf_pins -quiet -of_objects $n] [get_bd_intf_ports -quiet -of_objects $n]] $ip])" }
  }
  foreach p [lsort [get_bd_pins -quiet -of_objects $c]] {
    set n [get_bd_nets -quiet -of_objects $p]
    if {$n eq ""} { continue }
    if {[get_property TYPE $p] eq "clk"} {
      _p "  [get_property NAME $p] <- $n (clock, FREQ_HZ=[get_property -quiet CONFIG.FREQ_HZ $p])"
    } else {
      _p "  [get_property NAME $p] \[[_width $p]\] <- $n (from [_driver $n])"
    }
  }
}
_p "== Clock nets"
foreach n [lsort [get_bd_nets -hierarchical -quiet]] {
  set src [concat [get_bd_pins -quiet -of_objects $n -filter {DIR == O && TYPE == clk}] [get_bd_ports -quiet -of_objects $n -filter {DIR == I && TYPE == clk}]]
  if {$src eq ""} { continue }
  set s [lindex $src 0]
  lappend ::_listed $s
  _p "$n  from $s  FREQ_HZ=[get_property -quiet CONFIG.FREQ_HZ $s]  CLK_DOMAIN=[get_property -quiet CONFIG.CLK_DOMAIN $s]  loads=[llength [get_bd_pins -quiet -of_objects $n -filter {DIR == I}]]"
}
_p "== Reset nets"
foreach n [lsort [get_bd_nets -hierarchical -quiet]] {
  set src [concat [get_bd_pins -quiet -of_objects $n -filter {DIR == O && TYPE == rst}] [get_bd_ports -quiet -of_objects $n -filter {DIR == I && TYPE == rst}]]
  if {$src eq ""} { continue }
  set s [lindex $src 0]
  lappend ::_listed $s
  _p "$n  from $s  POLARITY=[get_property -quiet CONFIG.POLARITY $s]  loads=[llength [get_bd_pins -quiet -of_objects $n -filter {DIR == I}]]"
}
_p "== AXI4-Stream nets"
foreach n [lsort [get_bd_intf_nets -hierarchical -quiet]] {
  set ends [concat [get_bd_intf_pins -quiet -of_objects $n] [get_bd_intf_ports -quiet -of_objects $n]]
  set axis 0
  foreach e $ends { if {[string match "*:axis_rtl:*" [get_property VLNV $e]]} { set axis 1; break } }
  if {!$axis} { continue }
  set m [lindex [concat [get_bd_intf_pins -quiet -of_objects $n -filter {MODE == Master}] [get_bd_intf_ports -quiet -of_objects $n -filter {MODE == Slave}]] 0]
  if {$m eq ""} { set m [lindex $ends 0] }
  _p "$n  from $m  to [_others $ends $m]  FREQ_HZ=[get_property -quiet CONFIG.FREQ_HZ $m]  CLK_DOMAIN=[get_property -quiet CONFIG.CLK_DOMAIN $m]  TDATA_NUM_BYTES=[get_property -quiet CONFIG.TDATA_NUM_BYTES $m]"
}
# SE3: the raw stream data for the groups bd_info adds: each stream's ends, the clock and reset Vivado associates with
# each end (ASSOCIATED_BUSIF, ASSOCIATED_RESET; empty when not named), and every interface name on each block.
proc _assoc {e} {
  set name [get_property NAME $e]
  set cell [get_bd_cells -quiet -of_objects $e]
  if {$cell eq ""} { set clks [get_bd_ports -quiet -filter {TYPE == clk}]; set rsts [get_bd_ports -quiet -filter {TYPE == rst}] } else { set clks [get_bd_pins -quiet -of_objects $cell -filter {TYPE == clk}]; set rsts [get_bd_pins -quiet -of_objects $cell -filter {TYPE == rst}] }
  set k {}
  foreach c $clks { if {[lsearch -exact -nocase [split [get_property -quiet CONFIG.ASSOCIATED_BUSIF $c] :] $name] >= 0} { lappend k $c } }
  if {[llength $k] != 1} { return [list E $e {} {} {} {} {} {}] }
  set kn [get_bd_nets -quiet -of_objects $k]
  set r {}
  foreach rn [split [get_property -quiet CONFIG.ASSOCIATED_RESET $k] :] { foreach x $rsts { if {[string equal -nocase [get_property NAME $x] $rn]} { lappend r $x } } }
  if {[llength $r] != 1} { return [list E $e $k $kn [expr {$kn eq "" ? "" : [_driver $kn]}] {} {} {}] }
  set rn [get_bd_nets -quiet -of_objects $r]
  return [list E $e $k $kn [expr {$kn eq "" ? "" : [_driver $kn]}] $r $rn [expr {$rn eq "" ? "" : [_driver $rn]}]]
}
set _sf [open reports/bd_streams.txt w]
set ::_blocks {}
proc _block {e sf} {
  set cell [get_bd_cells -quiet -of_objects $e]
  set b [expr {$cell eq "" ? "/" : $cell}]
  if {[lsearch -exact $::_blocks $b] >= 0} { return }
  lappend ::_blocks $b
  set objs [expr {$cell eq "" ? [get_bd_intf_ports -quiet] : [get_bd_intf_pins -quiet -of_objects $cell]}]
  set names {}
  foreach o $objs { lappend names [get_property NAME $o] }
  puts $sf [join [list P $b [join $names { }]] "\t"]
}
foreach n [lsort [get_bd_intf_nets -hierarchical -quiet]] {
  set ends [concat [get_bd_intf_pins -quiet -of_objects $n] [get_bd_intf_ports -quiet -of_objects $n]]
  set axis 0
  foreach e $ends { if {[string match "*:axis_rtl:*" [get_property VLNV $e]]} { set axis 1; break } }
  if {!$axis} { continue }
  set m [lindex [concat [get_bd_intf_pins -quiet -of_objects $n -filter {MODE == Master}] [get_bd_intf_ports -quiet -of_objects $n -filter {MODE == Slave}]] 0]
  if {$m eq ""} { continue }
  set mon {}; set sinks {}
  foreach e $ends { if {$e eq $m} { continue }; if {[get_property -quiet MODE $e] eq "Monitor"} { lappend mon $e } else { lappend sinks $e } }
  foreach s $sinks {
    puts $_sf [join [list S $n $m $s [join $mon ,]] "\t"]
    puts $_sf [join [_assoc $m] "\t"]
    puts $_sf [join [_assoc $s] "\t"]
    _block $m $_sf; _block $s $_sf
  }
}
close $_sf
# GP1c: the single wires that are neither in an interface nor shown above as a clock or reset (a clock or reset
# source, or a connected clock or reset input, whose net is listed above), such as a clocking wizard's locked.
_p "== Other single-wire pins (per block: width, direction, net)"
foreach c [lsort [get_bd_cells -hierarchical -quiet]] {
  set on {}; set off {}
  foreach p [lsort [_ab_single [get_bd_pins -quiet -of_objects $c] [get_bd_intf_pins -quiet -of_objects $c]]] {
    set n [get_bd_nets -quiet -of_objects $p]
    if {[lsearch -exact $::_listed $p] >= 0 || ($n ne "" && [get_property -quiet TYPE $p] in {clk rst})} { continue }
    set w "[get_property NAME $p] \[[_width $p]\] [string tolower [get_property -quiet DIR $p]]"
    if {$n eq ""} { lappend off $w } else { lappend on "$w -> $n" }
  }
  if {![llength $on] && ![llength $off]} { continue }
  _p $c
  foreach l $on { _p "  $l" }
  if {[llength $off]} { _p "  not connected: [join $off {, }]" }
}
set _fp [open reports/bd_info.txt w]
puts $_fp [join $::_info "\n"]
close $_fp
puts "Wrote reports/bd_info.txt"`,
	},
	// Runs a change written as plain block design commands; opening, validating and saving stay here.
	bd_apply: {
		label: "Apply scripts/bd_change.tcl to the block design",
		body: String.raw`# scripts/bd_change.tcl holds only block design commands (create_bd_cell, set_property CONFIG.*,
# connect_bd_net, connect_bd_intf_net). This script opens the project and design, then validates and saves.
set _change scripts/bd_change.tcl
if {![file exists $_change]} { error "Write $_change first. Put only block design commands in it (create_bd_cell, set_property CONFIG.*, connect_bd_net, connect_bd_intf_net); bd_apply opens the project and design, then validates and saves." }
source $_change
validate_bd_design
save_bd_design`,
	},
	validate_bd: {
		label: "Validate block design",
		body: [
			"validate_bd_design",
			"file mkdir reports",
			"proc _json_str {s} { string map {\"\\\\\" \"\\\\\\\\\" \"\\\"\" \"\\\\\\\"\"} $s }",
			"proc _obj {s} { return \"\\{$s\\}\" }",
			"set _segs {}",
			"foreach _sp [lsort [get_bd_addr_spaces -hierarchical]] {",
			"  foreach _sg [lsort [get_bd_addr_segs -of_objects $_sp]] {",
			"    set _off [get_property OFFSET $_sg]",
			"    set _rng [get_property RANGE $_sg]",
			"    if {$_off ne \"\" && $_rng ne \"\"} {",
			"      lappend _segs [_obj [format {\"space\":\"%s\",\"segment\":\"%s\",\"base\":\"%s\",\"range\":\"%s\"} [_json_str $_sp] [_json_str $_sg] [_json_str $_off] [_json_str $_rng]]]",
			"    }",
			"  }",
			"}",
			"set _fp [open \"reports/bd_address_map.json\" w]",
			"puts $_fp [_obj \"\\\"segments\\\":\\[[join $_segs ,]\\]\"]",
			"close $_fp",
		].join("\n"),
	},
	report_util: { label: "Report utilization", body: "open_run synth_1\nreport_utilization -file utilization.rpt" },
	report_timing: {
		label: "Report timing",
		body: [
			"file mkdir reports",
			"open_run impl_1",
			"report_timing_summary -file reports/timing_summary.rpt",
			"proc _json_str {s} { string map {\"\\\\\" \"\\\\\\\\\" \"\\\"\" \"\\\\\\\"\"} $s }",
			"proc _obj {s} { return \"\\{$s\\}\" }",
			"proc _emit_paths {paths} {",
			"  set out {}",
			"  foreach p $paths {",
			"    set sl [get_property SLACK $p]",
			"    set sl_json [expr {$sl eq \"\" ? \"null\" : $sl}]",
			"    set sp [get_property STARTPOINT_PIN $p]",
			"    set ep [get_property ENDPOINT_PIN $p]",
			"    set sc [get_property STARTPOINT_CLOCK $p]",
			"    set ec [get_property ENDPOINT_CLOCK $p]",
			"    lappend out [_obj [format {\"slack\":%s,\"start\":\"%s\",\"end\":\"%s\",\"startClock\":\"%s\",\"endClock\":\"%s\"} $sl_json [_json_str $sp] [_json_str $ep] [_json_str $sc] [_json_str $ec]]]",
			"  }",
			"  return \"\\[[join $out ,]\\]\"",
			"}",
			"set _part [get_property PART [current_project]]",
			"set _setup [_emit_paths [get_timing_paths -max_paths 10 -delay_type max -nworst 1]]",
			"set _hold [_emit_paths [get_timing_paths -max_paths 10 -delay_type min -nworst 1]]",
			// get_timing_paths has no -unconstrained option (Vivado 2025.2). No "unconstrained" list is written: an empty list
			// would claim a measured zero. The reader lists paths without slack, and check_timing in the summary report covers the rest.
			"set _fp [open \"reports/timing_paths.json\" w]",
			"puts $_fp [_obj [format {\"part\":\"%s\",\"stage\":\"impl_1\",\"setup\":%s,\"hold\":%s} [_json_str $_part] $_setup $_hold]]",
			"close $_fp",
		].join("\n"),
	},
	xsa: { label: "Export hardware platform", body: "open_run impl_1\nwrite_hw_platform -fixed -include_bit -force design_1.xsa" },
	hls_csim: { label: "Simulate HLS design", body: "csim_design" },
	hls_csynth: { label: "Synthesize HLS design", body: "csynth_design" },
};

/** IL4: the bd_info preset's body, run by the bd_info tool after it opens the project read-only. */
export const BD_INFO_TCL = PRESET_DEFINITIONS.bd_info!.body;

export const templates = Object.entries(PRESET_DEFINITIONS).map(([name, def]) => ({
	name,
	label: def.label,
	run: (name.startsWith("hls_") ? `${hlsLauncher} ` : "vivado -mode batch -source ") + `scripts/agentbench/${name}.tcl`,
}));

function buildPresetScript(name: string, label: string, body: string): string {
	const isHls = name.startsWith("hls_");
	const isBd = name.startsWith("bd_") || name === "validate_bd";
	const targetHint = isHls ? "solution name." : isBd ? "block design name." : "run name below.";

	const lines = [
		`# ${label}.`,
		`# Edit the project path and ${targetHint}`,
		isHls ? "set project my_hls_project" : "set project design.xpr",
		...(isBd ? ["set bd_name design_1"] : []),
		...(isHls ? ["set solution solution1"] : []),
		"open_project $project",
		...(isBd ? ["open_bd_design [get_files ${bd_name}.bd]"] : []),
		...(isHls ? ["open_solution $solution"] : []),
		body,
		"exit",
		"",
	];
	return lines.join("\n");
}

async function ensureScriptFolder(folder: string): Promise<void> {
	for (const rel of ["scripts", "scripts/agentbench"]) {
		try {
			await mkdir(path.join(folder, rel));
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		}
		await resolveProjectFile(folder, rel);
	}
}

/** Write the starter Tcl script for preset `name` into scripts/agentbench/ if not already present. */
export async function installPreset(folder: string, name: string): Promise<void> {
	const preset = templates.find(item => item.name === name);
	const definition = PRESET_DEFINITIONS[name];
	if (!preset || !definition) {
		throw Error("Unknown command preset.");
	}

	const script = buildPresetScript(name, preset.label, definition.body);
	await ensureScriptFolder(folder);
	const targetPath = path.join(folder, "scripts/agentbench", `${name}.tcl`);
	try {
		await writeFile(targetPath, script, { flag: "wx" });
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
	}
}
