/**
 * SE4: bd_edit. The model writes a short list and the app writes the Tcl:
 *
 *   add <IP name> <new block>
 *   set <block> <setting> <value>
 *   connect <pin> <pin, wire or group path> [more...]
 *   disconnect <pin>
 *
 * The list is checked in TypeScript first (kinds of line, no Tcl characters), then passed to Vivado as data, never as
 * code, through one procedure of the app's own (EDIT_TCL). The model's own Tcl in bd_apply never gets that procedure.
 * In Vivado, `add` and `set` run first, so the new blocks' pins exist; then every `connect` and `disconnect` is checked
 * against the real design and each problem is printed as one AB_EDIT line, all of them before anything is reported.
 * Nothing is guessed: a wire name stands for its one source, two matches are both listed, a group path pairs in natural
 * order and needs equal counts, an occupied pin is refused, and an open clock or reset is named, never connected.
 * Everything after the Tcl (copy, validation, difference, card, backup, stop rule) is bd_apply's own code.
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

/** `module` is `add module <module> <block>` (args: module, block, and after findModuleFiles the file); `port` is `port <in|out> <name> [width]`. */
export interface EditLine { no: number; kind: "add" | "set" | "connect" | "disconnect" | "address" | "module" | "port"; args: string[] }

const USAGE = {
	add: "add <IP name> <new block>",
	set: "set <block> <setting> <value>",
	connect: "connect <pin> <pin, wire or group path> [more...]",
	disconnect: "disconnect <pin>",
	address: "address auto",
	module: "add module <Verilog module> <new block>",
	port: "port <in|out> <name> [width]",
} as const;
/** Characters a name or value never needs; refused so the list stays data inside the app's Tcl. */
const TCL_CHARS = /[{}[\]$\\";]/;

function header(ja: boolean, ran: boolean): string {
	return ran
		? (ja ? "bd_edit のリストに問題があります。何も変更していません (すべての行を確認しました):" : "bd_edit found problems in the list; nothing was changed (every line was checked):")
		: (ja ? "bd_edit のリストに問題があります。何も実行していません:" : "bd_edit found problems in the list; nothing was run:");
}
const at = (no: string | number, ja: boolean) => (ja ? `- ${no} 行目: ` : `- line ${no}: `);

export function parseEditList(text: string, ja: boolean): { ok: true; lines: EditLine[] } | { ok: false; text: string } {
	const lines: EditLine[] = [];
	const problems: string[] = [];
	text.split(/\r?\n/).forEach((raw, i) => {
		const no = i + 1;
		const line = raw.trim();
		if (!line || line.startsWith("#")) return;
		const [word = "", ...rest] = line.split(/\s+/);
		const kind = word.toLowerCase();
		if (TCL_CHARS.test(line)) {
			problems.push(`${at(no, ja)}${ja ? "名前と値に { } [ ] $ \\ \" ; は使えません。" : "names and values cannot contain { } [ ] $ \\ \" or ;."}`);
			return;
		}
		if (kind !== "add" && kind !== "set" && kind !== "connect" && kind !== "disconnect" && kind !== "address" && kind !== "port") {
			problems.push(`${at(no, ja)}${ja ? `「${word}」は行の種類ではありません。add、set、connect、disconnect、address、port のどれかを使ってください。` : `"${word}" is not a kind of line. Use add, set, connect, disconnect, address or port.`}`);
			return;
		}
		const k = kind === "add" && rest[0]?.toLowerCase() === "module" ? "module" : kind;
		let args = k === "module" ? rest.slice(1) : rest;
		// The forms the app itself shows: "add ip <IP> <block>", and a setting as NAME=value or NAME = value. A value may
		// contain = (only the first one splits); anything unclear is refused with the corrected line.
		const slot = (en: string, jp: string) => (ja ? jp : en);
		if (k === "add") {
			const ip = args[0]?.toLowerCase() === "ip";
			if (ip) args = args.slice(1);
			// A full IP name (vendor:library:name:version) is never a block name. After its own short name it says the IP twice.
			if (args[1]?.includes(":")) {
				if (args.length === 3 && args[1].split(":")[2] === args[0]) args = args.slice(1);
				else {
					problems.push(`${at(no, ja)}${slot(`${args[1]} is an IP name, not a name for the new block`, `${args[1]} は IP 名で、新しいブロックの名前ではありません`)}: add ${args[1]} ${args[2] ?? slot("<new block>", "<新しいブロック>")}`);
					return;
				}
			}
			if (ip && args.length !== 2) {
				problems.push(`${at(no, ja)}${slot("add needs an IP name and a new block name", "IP 名と新しいブロック名が必要です")}: add ${args[0] ?? slot("<IP name>", "<IP 名>")} ${args[1] ?? slot("<new block>", "<新しいブロック>")}`);
				return;
			}
		}
		if (k === "set" && (args.some((a, i) => i <= 1 && a.includes("=")) || args[2]?.startsWith("="))) {
			const one = args.length >= 1 && args[0]!.includes("=");
			const m = /^([^=\s]*)\s*=\s*(.*)$/.exec((one ? args : args.slice(1)).join(" "))!;
			const name = m[1]!, value = m[2]!.trim(), block = one ? "" : args[0]!;
			if (block && /^[A-Za-z_][\w.*]*$/.test(name) && value) args = [block, name, value];
			else {
				problems.push(`${at(no, ja)}${slot("write the setting without =, as set <block> <setting> <value>", "設定は = を付けずに set <ブロック> <設定> <値> と書いてください")}: set ${block || slot("<block>", "<ブロック>")} ${name || slot("<setting>", "<設定>")} ${value || slot("<value>", "<値>")}`);
				return;
			}
		}
		const bad = k === "add" || k === "module" ? args.length !== 2
			: k === "set" ? args.length < 3
			: k === "connect" ? args.length < 2
			: k === "address" ? args.length !== 1 || args[0]!.toLowerCase() !== "auto"
			: k === "port" ? args.length < 2 || args.length > 3 || !/^(in|out)$/i.test(args[0]!) || args[1]!.includes("/") || (args[2] !== undefined && !/^[1-9]\d{0,3}$/.test(args[2]))
			: args.length !== 1;
		if (bad) {
			const need = ja
				? { add: "IP 名と新しいブロック名が必要です", module: "Verilog のモジュール名と新しいブロック名が必要です", set: "ブロック、設定、値が必要です", connect: "ピンともう 1 つ以上が必要です", disconnect: "ピンを 1 つ指定してください", address: "書けるのは address auto だけです", port: "向き (in か out)、/ のない名前、必要なら幅 (1 以上の数) を指定してください" }[k]
				: { add: "add needs an IP name and a new block name", module: "add module needs a Verilog module name and a new block name", set: "set needs a block, a setting and a value", connect: "connect needs a pin and at least one more", disconnect: "disconnect needs one pin", address: "the only address line is address auto", port: "port needs a direction (in or out), a name without /, and a width (a number from 1) if wider than one bit" }[k];
			problems.push(`${at(no, ja)}${need}: ${USAGE[k]}`);
			return;
		}
		lines.push({ no, kind: k, args: k === "set" ? [args[0]!, args[1]!, args.slice(2).join(" ")] : k === "port" ? [args[0]!.toLowerCase(), ...args.slice(1)] : args });
	});
	if (problems.length) return { ok: false, text: [header(ja, false), ...problems].join("\n") };
	if (!lines.length) return { ok: false, text: ja ? "変更のリストを本文 (--- の後) に書いてください。" : "Write the list of changes in the body, after ---." };
	return { ok: true, lines };
}

/** The one command the safe interpreter runs for a list: its argument is a braced literal, so nothing in it is evaluated. */
export function editTcl(lines: readonly EditLine[]): string {
	return `_ed_run {${lines.map((l) => `{${l.no} ${l.kind} ${l.args.map((a) => `{${a}}`).join(" ")}}`).join(" ")}}`;
}

/** The app's own Tcl for the list, defined in Vivado's main interpreter and offered to the safe one only for bd_edit. */
export const EDIT_TCL = String.raw`proc _ed_say {args} { puts "AB_EDIT\t[join $args \t]"; incr ::_ed_bad }
proc _ed_hint {args} { puts "AB_EDIT_HINT\t[join $args \t]" }
proc _ed_join {objs} { set out {}; foreach o $objs { lappend out $o }; return [join $out ,] }
# The names offered for a name that matches nothing: the block's own pins, else every block and outside pin.
proc _ed_near {path} {
  set c [get_bd_cells -quiet [file dirname $path]]
  if {$c ne "" && [file dirname $path] ne "/"} { return [_ed_join [concat [get_bd_intf_pins -quiet -of_objects $c] [get_bd_pins -quiet -of_objects $c]]] }
  return [_ed_join [concat [get_bd_cells -quiet -hierarchical] [get_bd_intf_ports -quiet] [get_bd_ports -quiet]]]
}
proc _ed_path {tok} { set t [string trim $tok "<>"]; if {[string index $t 0] ne "/"} { set t "/$t" }; return $t }
# An object again from its name and kind, so Vivado gets an object and not a string. A top-level name is an outside
# pin first: Vivado 2025.2 also returns /out_b from get_bd_intf_pins, and that object has no net.
proc _ed_obj {o} {
  lassign $o kind name
  set top [expr {[file dirname $name] eq "/"}]
  if {$kind eq "intf"} {
    if {$top} { set x [get_bd_intf_ports -quiet $name]; if {$x ne ""} { return $x } }
    set x [get_bd_intf_pins -quiet $name]; if {$x eq ""} { set x [get_bd_intf_ports -quiet $name] }; return $x
  }
  if {$top} { set x [get_bd_ports -quiet $name]; if {$x ne ""} { return $x } }
  set x [get_bd_pins -quiet $name]; if {$x eq ""} { set x [get_bd_ports -quiet $name] }; return $x
}
proc _ed_net {o} { if {[lindex $o 0] eq "intf"} { return [get_bd_intf_nets -quiet -of_objects [_ed_obj $o]] }; return [get_bd_nets -quiet -of_objects [_ed_obj $o]] }
proc _ed_members {o net} {
  if {[lindex $o 0] eq "intf"} { return [concat [get_bd_intf_pins -quiet -of_objects $net] [get_bd_intf_ports -quiet -of_objects $net]] }
  return [concat [get_bd_pins -quiet -of_objects $net] [get_bd_ports -quiet -of_objects $net]]
}
# A name: a pin or outside pin, with or without its first /, in < > or not; a wire or interface wire stands for its one
# source; a * path gives every match in natural order. Returns {kind name} items, or nothing after saying why.
proc _ed_find {no tok} {
  set t [_ed_path $tok]
  if {[string first * $t] >= 0} {
    set kind intf
    set hits [concat [get_bd_intf_pins -quiet $t] [get_bd_intf_ports -quiet $t]]
    if {![llength $hits]} { set kind wire; set hits [concat [get_bd_pins -quiet $t] [get_bd_ports -quiet $t]] }
    if {![llength $hits]} { _ed_nomatch $no $tok $t; return {} }
    set out {}
    foreach h [lsort -dictionary $hits] { lappend out [list $kind $h] }
    return $out
  }
  set found {}
  foreach o [concat [get_bd_intf_pins -quiet $t] [get_bd_intf_ports -quiet $t]] { lappend found [list intf $o] }
  foreach o [concat [get_bd_pins -quiet $t] [get_bd_ports -quiet $t]] { lappend found [list wire $o] }
  # A pin or outside pin is named exactly; a wire of that name is read only when no pin has it.
  if {[llength $found] == 1} { return $found }
  if {![llength $found]} {
  foreach n [get_bd_nets -quiet $t] {
    set src [concat [get_bd_pins -quiet -of_objects $n -filter {DIR == O}] [get_bd_ports -quiet -of_objects $n -filter {DIR == I}]]
    if {[llength $src] != 1} { _ed_say sources $no $tok [llength $src] [_ed_join $src]; return {} }
    lappend found [list wire [lindex $src 0]]
  }
  foreach n [get_bd_intf_nets -quiet $t] {
    set src [concat [get_bd_intf_pins -quiet -of_objects $n -filter {MODE == Master}] [get_bd_intf_ports -quiet -of_objects $n -filter {MODE == Slave}]]
    if {[llength $src] != 1} { _ed_say sources $no $tok [llength $src] [_ed_join $src]; return {} }
    lappend found [list intf [lindex $src 0]]
  }
  }
  set one {}
  foreach f $found { if {[lsearch -exact $one $f] < 0} { lappend one $f } }
  if {[llength $one] == 1} { return $one }
  if {[llength $one] > 1} { set names {}; foreach f $one { lappend names [lindex $f 1] }; _ed_say ambiguous $no $tok [join $names ,]; return {} }
  _ed_nomatch $no $tok $t
  return {}
}
# A name that matches nothing: first whether its block is there at all (a failed list kept none of its blocks).
proc _ed_nomatch {no tok t} {
  set dir [file dirname $t]
  if {$dir ne "/" && [string first * $dir] < 0 && [get_bd_cells -quiet $dir] eq ""} { _ed_say noblock $no $tok $dir [_ed_join [lsort -dictionary [get_bd_cells -quiet]]]; return }
  # A block this list adds has its default settings, and a setting may be what makes the pin: its count settings (a
  # name with NUM or COUNT and no slot index) are named with their values, since an IP can have thousands of settings.
  if {[info exists ::_ed_new] && [lsearch -exact $::_ed_new $dir] >= 0} {
    set cell [get_bd_cells -quiet $dir]
    set counts {}
    foreach p [lsort -dictionary [list_property $cell CONFIG.*]] {
      set n [string range $p 7 end]
      if {[regexp -nocase {NUM|COUNT} $n] && ![regexp {_[0-9]+_} $n] && [llength $counts] < 8} { lappend counts "$n=[get_property $p $cell]" }
    }
    _ed_say newpin $no $tok $dir [_ed_near $t] [lindex [split [get_property -quiet VLNV $cell] :] 2] [join $counts {;}] {*}[_ed_pretype $t]
    return
  }
  _ed_say nomatch $no $tok [_ed_near $t]
}
# The other end of a connect line, quietly: an interface pin or outside pin, or the one source of an interface wire.
proc _ed_quiet {tok} {
  set t [_ed_path $tok]
  set hits [lsort -dictionary [concat [get_bd_intf_ports -quiet $t] [get_bd_intf_pins -quiet $t]]]
  if {[llength $hits]} { return [list intf [lindex $hits 0]] }
  if {[string first * $t] >= 0} { return {} }
  foreach n [get_bd_intf_nets -quiet $t] {
    set src [concat [get_bd_intf_pins -quiet -of_objects $n -filter {MODE == Master}] [get_bd_intf_ports -quiet -of_objects $n -filter {MODE == Slave}]]
    if {[llength $src] == 1} { return [list intf [lindex $src 0]] }
  }
  return {}
}
# A pin of a new block that matches nothing: when the block's interface pin with the same name before the number and
# the same number (any number for a *) has a type other than the other end's, the set lines for the type (fix 1's
# _ed_typefix, read from the real block). For a *, the number in the setting name becomes a * too. Sets nothing.
proc _ed_pretype {t} {
  if {![info exists ::_ed_other] || $::_ed_other eq ""} { return {} }
  if {![regexp {^([^0-9*]*)([0-9]+|\*)(.*)$} [file tail $t] -> stem num rest]} { return {} }
  set other [_ed_quiet $::_ed_other]
  if {![llength $other]} { return {} }
  set want [get_property -quiet VLNV [_ed_obj $other]]
  if {$want eq ""} { return {} }
  set cell [get_bd_cells -quiet [file dirname $t]]
  set pick ""; set pnum ""
  foreach p [lsort -dictionary [get_bd_intf_pins -quiet -of_objects $cell]] {
    if {![regexp {^([^0-9]*)([0-9]+)(.*)$} [file tail $p] -> s n r]} { continue }
    if {![string equal -nocase $s $stem] || ($num ne "*" && $n ne $num)} { continue }
    set close [expr {[string equal -nocase -length [string length $r] $r $rest] || [string equal -nocase -length [string length $rest] $r $rest]}]
    if {$pick eq "" || ($close && $n eq $pnum && !$pclose)} { set pick $p; set pnum $n; set pclose $close }
  }
  if {$pick eq ""} { return {} }
  set have [get_property -quiet VLNV $pick]
  if {$have eq "" || [string equal -nocase $have $want]} { return {} }
  set fix [_ed_typefix [list intf $pick] $other]
  if {$num eq "*" && $fix ne "-"} {
    set out {}
    foreach f [split $fix {;}] {
      lassign [split $f |] c n w
      if {$c eq $cell} { regsub [format {(^|_)%s(_|$)} $pnum] $n {\1*\2} n }
      lappend out "$c|$n|$w"
    }
    set fix [join [lsort -unique $out] {;}]
  }
  return [list $pick $have [lindex $other 1] $want $fix]
}
# Occupied: a sink already on a net (an input pin, an output port, a slave or monitor interface). A source may join.
proc _ed_sink {o} {
  set x [_ed_obj $o]
  if {[lindex $o 0] eq "intf"} {
    set mode [get_property -quiet MODE $x]
    if {[get_bd_intf_ports -quiet [lindex $o 1]] ne ""} { return 1 }
    return [expr {$mode ne "Master"}]
  }
  set dir [get_property -quiet DIR $x]
  if {[get_bd_ports -quiet [lindex $o 1]] ne ""} { return [expr {$dir eq "O"}] }
  return [expr {$dir eq "I"}]
}
proc _ed_free {no o} {
  set net [_ed_net $o]
  if {$net eq ""} { return 1 }
  set others {}
  foreach m [_ed_members $o $net] { if {$m ne [lindex $o 1]} { lappend others $m } }
  if {![llength $others]} { return 1 }
  _ed_say occupied $no [lindex $o 1] $net [_ed_join $others]
  return 0
}
# Fix 1: the settings of a refused pin's block whose value is that pin's interface type, read from the real block, as
# block|setting|the other pin's type. Narrowed to the pin's numbered part (SLOT_0 of SLOT_0_AXI) when that names some;
# all of them otherwise. "-" when neither block has such a setting.
proc _ed_typefix {a b} {
  set out {}
  foreach o [list $a $b] other [list $b $a] {
    set obj [_ed_obj $o]
    set cell [get_bd_cells -quiet -of_objects $obj]
    if {$cell eq ""} { continue }
    set vl [get_property -quiet VLNV $obj]; set want [get_property -quiet VLNV [_ed_obj $other]]
    if {$vl eq "" || $want eq ""} { continue }
    set all {}
    foreach p [lsort -dictionary [list_property $cell CONFIG.*]] { if {[string equal -nocase [get_property $p $cell] $vl]} { lappend all [string range $p 7 end] } }
    if {![llength $all]} { continue }
    set mine {}
    if {[regexp {^(.*?[0-9]+)} [file tail [lindex $o 1]] -> stem]} {
      foreach n $all { if {[regexp -nocase [format {(^|_)%s(_|$)} $stem] $n]} { lappend mine $n } }
    }
    if {![llength $mine]} { set mine $all }
    foreach n $mine { lappend out "$cell|$n|$want" }
  }
  if {![llength $out]} { return "-" }
  return [join $out {;}]
}
# Fix 2: a set line with a * in the setting name, over the settings the block has now. A block lists the settings of
# every slot, also unused ones, and takes values for them (Vivado 2025.2); so when the text before the * names some of
# the block's pins (SLOT_ of C_SLOT_*_INTF_TYPE, IN of IN*_WIDTH), only the settings whose number a pin has are set.
proc _ed_inuse {cell stem star} {
  foreach p [concat [get_bd_pins -quiet -of_objects $cell] [get_bd_intf_pins -quiet -of_objects $cell]] {
    if {[regexp -nocase [format {^%s%s([^0-9]|$)} $stem $star] [file tail $p]]} { return 1 }
  }
  return 0
}
proc _ed_setstar {no name cell prop val have} {
  set matches [lsearch -all -inline -nocase -glob $have $prop]
  if {![llength $matches]} { _ed_say noprop $no $name $prop [join $have ,]; return }
  set pat [string range $prop 7 end]
  set stem [regsub -nocase {^C_} [string range $pat 0 [expr {[string first * $pat] - 1}]] ""]
  set used {}; set left {}
  foreach m $matches {
    set star ""
    regexp -nocase [format {^%s$} [string map {* (.*?)} $pat]] [string range $m 7 end] -> star
    if {[_ed_inuse $cell $stem $star]} { lappend used $m } else { lappend left $m }
  }
  if {![llength $used]} { set used $matches; set left {} }
  foreach m $used {
    if {[catch {set_property $m $val $cell} e]} { _ed_say failed $no $name $m [string map {\n { }} $e]; return }
    set got [get_property $m $cell]
    if {![string equal -nocase $got $val]} { _ed_say noeffect $no $name $m $val $got }
  }
  set u {}; foreach m $used { lappend u [string range $m 7 end] }
  set l {}; foreach m $left { lappend l [string range $m 7 end] }
  puts "AB_EDIT_SET\t$no\t$name\t[join $u ,]\t[join $l ,]"
}
proc _ed_monitor {o} { expr {[lindex $o 0] eq "intf" && [get_property -quiet MODE [_ed_obj $o]] eq "Monitor"} }
proc _ed_connect {no group} {
  set kinds {}
  foreach o $group { if {[lsearch -exact $kinds [lindex $o 0]] < 0} { lappend kinds [lindex $o 0] } }
  if {[llength $kinds] > 1} {
    set i [lsearch -index 0 $group intf]; set w [lsearch -index 0 $group wire]
    _ed_say mixed $no [lindex $group $i 1] [lindex $group $w 1]; return
  }
  if {$kinds eq "intf"} {
    if {[llength $group] != 2} { _ed_say toomany $no [lindex $group 0 1]; return }
    lassign $group a b
    # A monitor joins a stream that is already connected; otherwise both ends must be free.
    if {[_ed_monitor $a]} { if {![_ed_free $no $a]} { return } } elseif {[_ed_monitor $b]} { if {![_ed_free $no $b]} { return } } else { if {![_ed_free $no $a] || ![_ed_free $no $b]} { return } }
    set ta [get_property -quiet VLNV [_ed_obj $a]]; set tb [get_property -quiet VLNV [_ed_obj $b]]
    if {[catch {connect_bd_intf_net [_ed_obj $a] [_ed_obj $b]} e]} {
      if {$ta ne $tb} { _ed_say notmade $no [lindex $a 1] [lindex $b 1] $ta $tb [_ed_typefix $a $b] } else { _ed_say failed $no [lindex $a 1] [lindex $b 1] [string map {\n { }} $e] }
      return
    }
    # Vivado only warns when the interface types differ, and connects nothing: every connection is read back.
    set na [_ed_net $a]
    if {$na eq "" || $na ne [_ed_net $b]} { _ed_say notmade $no [lindex $a 1] [lindex $b 1] $ta $tb [_ed_typefix $a $b] }
    return
  }
  set ok 1
  foreach o $group { if {[_ed_sink $o] && ![_ed_free $no $o]} { set ok 0 } }
  if {!$ok} { return }
  set objs {}
  foreach o $group { lappend objs [_ed_obj $o] }
  if {[catch {connect_bd_net {*}$objs} e]} { _ed_say failed $no [lindex $group 0 1] [lindex $group 1 1] [string map {\n { }} $e]; return }
  set n0 [_ed_net [lindex $group 0]]
  foreach o [lrange $group 1 end] { if {$n0 eq "" || [_ed_net $o] ne $n0} { _ed_say notmade $no [lindex $group 0 1] [lindex $o 1]; break } }
}
proc _ed_ip {no name} {
  if {[regexp {^[^:]+:[^:]+:[^:]+:[^:]+$} $name]} {
    if {[get_ipdefs -quiet -all $name] eq ""} { _ed_say noip $no $name; return "" }
    return $name
  }
  set defs [get_ipdefs -quiet -filter "NAME == $name"]
  if {![llength $defs]} { _ed_say noip $no $name; return "" }
  # The newest version of each vendor:library:name; two different ones are both named.
  set best [dict create]
  foreach d [lsort -dictionary $defs] { dict set best [join [lrange [split $d :] 0 2] :] $d }
  if {[dict size $best] > 1} { _ed_say ambiguousip $no $name [join [dict values $best] ,]; return "" }
  return [lindex [dict values $best] 0]
}
proc _ed_run {lines} {
  set ::_ed_bad 0
  set ::_ed_new {}
  set skip {}
  # 1. add and set first: a new block's pins exist only after them.
  foreach l $lines {
    lassign $l no kind a b c
    if {$kind eq "add"} {
      set name [_ed_path $b]
      if {[get_bd_cells -quiet $name] ne ""} { _ed_say exists $no $name; continue }
      set v [_ed_ip $no $a]
      if {$v eq ""} { lappend skip $name; continue }
      if {[catch {create_bd_cell -type ip -vlnv $v [string trimleft $name /]} e]} { _ed_say failed $no $a $name [string map {\n { }} $e]; lappend skip $name; continue }
      lappend ::_ed_new $name
    } elseif {$kind eq "module"} {
      # SE4b: a Verilog module from the open folder; its file is added to this project first when it is not in it.
      set name [_ed_path $b]
      if {[get_bd_cells -quiet $name] ne ""} { _ed_say exists $no $name; lappend skip $name; continue }
      if {$c ne ""} {
        if {[catch {add_files -norecurse $c} e]} { _ed_say failed $no $c "" [string map {\n { }} $e]; lappend skip $name; continue }
        catch {update_compile_order -fileset sources_1}
      }
      if {[catch {create_bd_cell -type module -reference $a [string trimleft $name /]} e]} { _ed_say failed $no $a $name [string map {\n { }} $e]; lappend skip $name; continue }
      lappend ::_ed_new $name
    } elseif {$kind eq "port"} {
      # SE4b: an outside pin; its location is the user's to give in the constraints file.
      set name [string trimleft $b /]
      if {[get_bd_ports -quiet /$name] ne "" || [get_bd_intf_ports -quiet /$name] ne ""} { _ed_say exists $no /$name; continue }
      set dir [expr {$a eq "in" ? "I" : "O"}]
      if {$c ne "" && $c > 1} { set bad [catch {create_bd_port -dir $dir -from [expr {$c - 1}] -to 0 $name} e] } else { set bad [catch {create_bd_port -dir $dir $name} e] }
      if {$bad} { _ed_say failed $no /$name "" [string map {\n { }} $e]; continue }
      puts "AB_EDIT_PORT\t/$name"
    } elseif {$kind eq "set"} {
      set name [_ed_path $a]
      if {[lsearch -exact $skip $name] >= 0} { continue }
      set cell [get_bd_cells -quiet $name]
      if {$cell eq ""} { _ed_say nomatch $no $a [_ed_join [get_bd_cells -quiet -hierarchical]]; continue }
      set prop [expr {[string match -nocase CONFIG.* $b] ? "CONFIG.[string range $b 7 end]" : "CONFIG.$b"}]
      set have [list_property $cell CONFIG.*]
      if {[string first * $prop] >= 0} { _ed_setstar $no $name $cell $prop $c $have; continue }
      set i [lsearch -exact -nocase $have $prop]
      if {$i < 0} { _ed_say noprop $no $name $prop [join $have ,]; continue }
      set prop [lindex $have $i]
      if {[catch {set_property $prop $c $cell} e]} { _ed_say failed $no $name $prop [string map {\n { }} $e]; continue }
      set got [get_property $prop $cell]
      if {![string equal -nocase $got $c]} { _ed_say noeffect $no $name $prop $c $got }
    }
  }
  # 2. connect and disconnect, in order, each checked against the design as it is then.
  foreach l $lines {
    set no [lindex $l 0]; set kind [lindex $l 1]; set toks [lrange $l 2 end]
    if {$kind ne "connect" && $kind ne "disconnect"} { continue }
    set blocked 0
    foreach t $toks { if {[lsearch -exact $skip [file dirname [_ed_path $t]]] >= 0} { set blocked 1 } }
    if {$blocked} { continue }
    if {$kind eq "disconnect"} {
      set o [_ed_find $no [lindex $toks 0]]
      if {[llength $o] != 1} { if {[llength $o] > 1} { _ed_say toomany $no [lindex $toks 0] }; continue }
      set o [lindex $o 0]
      set net [_ed_net $o]
      if {$net eq ""} { _ed_say notconnected $no [lindex $o 1]; continue }
      set cmd [expr {[lindex $o 0] eq "intf" ? "disconnect_bd_intf_net" : "disconnect_bd_net"}]
      if {[catch {$cmd $net [_ed_obj $o]} e]} { _ed_say failed $no [lindex $o 1] $net [string map {\n { }} $e]; continue }
      # A wire left with one end is removed, so the other end is free again.
      if {[llength [_ed_members $o $net]] < 2} { catch {delete_bd_objs $net} }
      continue
    }
    set ::_ed_other [lindex $toks 1]
    set left [_ed_find $no [lindex $toks 0]]
    set right {}
    set missing [expr {![llength $left]}]
    set ::_ed_other [lindex $toks 0]
    foreach t [lrange $toks 1 end] { set r [_ed_find $no $t]; if {![llength $r]} { set missing 1 }; set right [concat $right $r] }
    set ::_ed_other ""
    if {$missing} { continue }
    if {[llength $left] == 1} { _ed_connect $no [concat $left $right]; continue }
    if {[llength $left] != [llength $right]} { _ed_say count $no [lindex $toks 0] [llength $left] [llength $right]; continue }
    foreach a $left b $right { _ed_connect $no [list $a $b] }
  }
  # SE4b: address auto, after the connections: Vivado gives addresses to the segments that have none. The app compares
  # every address before and after, and a change that moves an existing one is never applied.
  foreach l $lines {
    if {[lindex $l 1] ne "address" || $::_ed_bad} { continue }
    if {[catch {assign_bd_address} e]} { _ed_say failed [lindex $l 0] "address auto" "" [string map {\n { }} $e] }
  }
  # 3. An open clock or reset of a new block: name the ones the streams connected to it use. Nothing is connected here.
  if {!$::_ed_bad} {
    foreach cell $::_ed_new {
      set clocks {}; set resets {}
      foreach ip [get_bd_intf_pins -quiet -of_objects [get_bd_cells -quiet $cell]] {
        set net [get_bd_intf_nets -quiet -of_objects $ip]
        if {$net eq ""} { continue }
        foreach e [concat [get_bd_intf_pins -quiet -of_objects $net] [get_bd_intf_ports -quiet -of_objects $net]] {
          if {$e eq $ip} { continue }
          set owner [get_bd_cells -quiet -of_objects $e]
          set clks [expr {$owner eq "" ? [get_bd_ports -quiet -filter {TYPE == clk}] : [get_bd_pins -quiet -of_objects $owner -filter {TYPE == clk}]}]
          foreach k $clks {
            if {[lsearch -exact -nocase [split [get_property -quiet CONFIG.ASSOCIATED_BUSIF $k] :] [get_property NAME $e]] < 0} { continue }
            set kn [get_bd_nets -quiet -of_objects $k]
            if {$kn ne ""} { foreach s [concat [get_bd_pins -quiet -of_objects $kn -filter {DIR == O}] [get_bd_ports -quiet -of_objects $kn -filter {DIR == I}]] { if {[lsearch -exact $clocks $s] < 0} { lappend clocks $s } } }
            foreach rn [split [get_property -quiet CONFIG.ASSOCIATED_RESET $k] :] {
              set rp [expr {$owner eq "" ? [get_bd_ports -quiet /$rn] : [get_bd_pins -quiet $owner/$rn]}]
              if {$rp eq ""} { continue }
              set rnet [get_bd_nets -quiet -of_objects $rp]
              if {$rnet ne ""} { foreach s [concat [get_bd_pins -quiet -of_objects $rnet -filter {DIR == O}] [get_bd_ports -quiet -of_objects $rnet -filter {DIR == I}]] { if {[lsearch -exact $resets $s] < 0} { lappend resets $s } } }
            }
          }
        }
      }
      foreach p [get_bd_pins -quiet -of_objects [get_bd_cells -quiet $cell] -filter {DIR == I && (TYPE == clk || TYPE == rst)}] {
        if {[get_bd_nets -quiet -of_objects $p] ne ""} { continue }
        if {[get_property TYPE $p] eq "clk"} { _ed_hint clock $p [join $clocks ,] } else { _ed_hint reset $p [join $resets ,] }
      }
    }
  }
  if {$::_ed_bad} { error "AB_EDIT_FAILED $::_ed_bad" }
}`;

/** Levenshtein distance, for the closest real names. */
function distance(a: string, b: string): number {
	const row = Array.from({ length: b.length + 1 }, (_, j) => j);
	for (let i = 1; i <= a.length; i++) {
		let prev = row[0]!;
		row[0] = i;
		for (let j = 1; j <= b.length; j++) {
			const cur = row[j]!;
			row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
			prev = cur;
		}
	}
	return row[b.length]!;
}
function closest(token: string, candidates: string[], n = 5): string[] {
	const want = (token.replace(/[<>]/g, "").split("/").pop() ?? token).toLowerCase();
	return [...new Set(candidates.filter(Boolean))]
		.map((c, i) => ({ c, i, d: distance(want, (c.split("/").pop() ?? c).toLowerCase()) }))
		.sort((x, y) => x.d - y.d || x.i - y.i)
		.slice(0, n)
		.map((x) => x.c);
}

/**
 * Fix 2: for the card, what each set line with a * changed and what it left (settings of numbers no pin of the block
 * has). From AB_EDIT_SET lines: line, block, changed names, left names.
 */
export function starSetsNote(sets: readonly string[], list: string, ja: boolean): string {
	const rows = list.split(/\r?\n/);
	return sets.map((raw) => {
		const [no = "", block = "", used = "", left = ""] = raw.split("\t");
		const line = (rows[Number(no) - 1] ?? "").trim();
		const u = used.split(",").filter(Boolean), l = left.split(",").filter(Boolean);
		const sep = ja ? "、" : ", ";
		const short = l.length > 4 ? `${l.length}${ja ? " 個" : " settings"} (${[l[0], l[1], ja ? "…" : "...", l[l.length - 1]].join(sep)})` : l.join(sep);
		if (ja) return `${no} 行目 (${line}) で変更した設定: ${u.join(sep)}。${l.length ? `${block} にその番号のピンがないため変えていない設定: ${short}。` : ""}`;
		return `Line ${no} (${line}) changed: ${u.join(sep)}.${l.length ? ` Left as they are, because no pin of ${block} has their number: ${short}.` : ""}`;
	}).join("\n");
}

/** Fix 1: the set lines that change a refused pin's interface type ("-": no setting has it; empty: not read). */
function typeFix(raw: string, ja: boolean): string {
	if (!raw) return "";
	if (raw === "-") return ja ? "どちらのブロックの設定にもこの種類はないため、set の行では変えられません。" : " No setting of either block has one of these types, so a set line cannot change them.";
	const lines = raw.split(";").filter(Boolean).map((f) => { const [cell = "", name = "", type = ""] = f.split("|"); return `set ${cell.replace(/^\//, "")} ${name} ${type}`; });
	const renamed = ja ? "ピンの名前が変わることがあります (bd_edit がブロックのピンを示します)。リスト全体をもう一度送ってください。" : " The pin may get a new name then (bd_edit lists the block's pins), so send the whole list again.";
	return lines.length === 1
		? (ja ? `次の設定がこのピンの種類を持っています。変えるにはリストに追加してください: ${lines[0]}。${renamed}` : ` This setting has the pin's type; to change it, add to the list: ${lines[0]}.${renamed}`)
		: (ja ? `次の設定がこのピンの種類を持っています。変えるにはリストにどれかを追加してください: ${lines.join("; ")}。${renamed}` : ` These settings have the pin's type; to change it, add to the list one of: ${lines.join("; ")}.${renamed}`);
}

/** The list's problems that Vivado found, worded in the session's language; undefined when the failure is not the list's. */
export function editFailure(trial: { ok: false; stage: string; text: string; edit?: string[] }, ja: boolean): { kind: string; text: string } | undefined {
	if (!trial.edit?.length) return undefined;
	const kinds = new Set<string>();
	const lines = trial.edit.map((raw) => {
		const [kind = "", no = "", a = "", b = "", c = "", d = "", e = ""] = raw.split("\t");
		// Count settings in the form a list takes: set <block> NAME <number> (now value).
		const counts = e.split(";").filter(Boolean).map((nv) => {
			const i = nv.indexOf("=");
			return ja ? `set ${b.replace(/^\//, "")} ${nv.slice(0, i)} <数> (今は ${nv.slice(i + 1)})` : `set ${b.replace(/^\//, "")} ${nv.slice(0, i)} <number> (now ${nv.slice(i + 1)})`;
		}).join(ja ? "、" : "; ");
		// Part 3: the closest pin of a new block, its type, the other end and its type, and the set lines for the type.
		const [, , , , , , , pin = "", pinType = "", other = "", otherType = "", fix = ""] = raw.split("\t");
		const closer = pin ? [` The closest pin ${pin} is ${pinType}, but ${other} is ${otherType}.${typeFix(fix, false)}`, `近いピン ${pin} は ${pinType} ですが、${other} は ${otherType} です。${typeFix(fix, true)}`] : ["", ""];
		kinds.add(kind);
		const list = (s: string) => s.split(",").filter(Boolean).join(ja ? "、" : ", ");
		const say: Record<string, [string, string]> = {
			nomatch: [`${a} matches nothing. Closest: ${closest(a, b.split(",")).join(", ")}`, `${a} に一致するものがありません。近い名前: ${closest(a, b.split(",")).join("、")}`],
			newpin: [`${a} matches nothing. Closest: ${closest(a, c.split(",")).join(", ")}. ${b} is new in this list and has its default settings; a setting (such as a count) may make the pin you want${counts ? ` (its count settings: ${counts})` : ""}${d ? `; ip_params ${d} lists them all` : ""}. Add that set line to this list.${closer[0]}`, `${a} に一致するものがありません。近い名前: ${closest(a, c.split(",")).join("、")}。${b} はこのリストで追加したので既定の設定です。設定 (数など) で目的のピンができることがあります${counts ? ` (数の設定: ${counts})` : ""}${d ? `。ip_params ${d} ですべて一覧できます` : ""}。その set の行をこのリストに入れてください。${closer[1]}`],
			notmade: c && d && c !== d
				? [`Vivado did not connect ${a} (${c}) with ${b} (${d}): the interface types differ.${typeFix(e, false)}`, `Vivado は ${a} (${c}) と ${b} (${d}) を接続しませんでした: インターフェースの種類が違います。${typeFix(e, true)}`]
				: [`Vivado did not connect ${a} with ${b} (see its warnings in the log).`, `Vivado は ${a} と ${b} を接続しませんでした (ログの警告を見てください)。`],
			noblock: [`there is no block ${b} in the design (blocks: ${list(c.split(",").slice(0, 8).join(","))}). A list that failed changed nothing, so a block it added is not there: put its add line in this list.`, `デザインにブロック ${b} はありません (ブロック: ${list(c.split(",").slice(0, 8).join(","))})。失敗したリストは何も変えないので、そこで add したブロックもありません。このリストに add の行を入れてください。`],
			ambiguous: [`${a} matches more than one: ${list(b)}. Name one of them.`, `${a} は複数に一致します: ${list(b)}。どれか 1 つを指定してください。`],
			sources: [`the wire ${a} has ${b} sources${c ? ` (${list(c)})` : ""}; name the pin instead.`, `ワイヤー ${a} には送り元が ${b} 個あります${c ? ` (${list(c)})` : ""}。ピンを指定してください。`],
			count: [`${a} gives ${b} pins, the other side ${c}. The counts must match.`, `${a} は ${b} 本、相手側は ${c} 本です。数を合わせてください。`],
			occupied: [`${a} is already connected (net ${b}, with ${list(c)}). To replace that, disconnect it first.`, `${a} は既に接続されています (ネット ${b}、相手 ${list(c)})。置き換えるなら先に disconnect してください。`],
			noeffect: [`${b} of ${a} stays ${d} after setting ${c} (Vivado did not take the value).`, `${a} の ${b} を ${c} にしましたが ${d} のままです (Vivado が受け付けませんでした)。`],
			noprop: [`${a} has no setting ${b}. Closest: ${closest(b, c.split(",")).join(", ")}`, `${a} に設定 ${b} はありません。近い名前: ${closest(b, c.split(",")).join("、")}`],
			noip: [`no IP named ${a} in the catalog (ip_search finds the name).`, `カタログに ${a} という IP はありません (ip_search で名前を探せます)。`],
			ambiguousip: [`${a} names more than one IP: ${list(b)}. Write the full name.`, `${a} は複数の IP を指します: ${list(b)}。完全な名前を書いてください。`],
			exists: [`a block named ${a} is already in the design; choose another name.`, `${a} という名前のブロックは既にあります。別の名前にしてください。`],
			mixed: [`${a} is an interface and ${b} a single wire; they cannot be connected.`, `${a} はインターフェースで ${b} は単線です。接続できません。`],
			toomany: [`${a} is an interface; it connects to exactly one other interface (use a group path for several).`, `${a} はインターフェースです。相手は 1 つだけです (複数ならグループのパスを使ってください)。`],
			notconnected: [`${a} is not connected, so there is nothing to disconnect.`, `${a} は接続されていないため、disconnect するものがありません。`],
			failed: [`Vivado refused ${a}${b ? ` with ${b}` : ""}: ${c}`, `Vivado が ${a}${b ? ` と ${b}` : ""} を受け付けませんでした: ${c}`],
		};
		const text = say[kind] ?? [`${kind} ${a} ${b} ${c}`.trim(), `${kind} ${a} ${b} ${c}`.trim()];
		return `${at(no, ja)}${text[ja ? 1 : 0]}`;
	});
	return { kind: `bd_edit: ${[...kinds].sort().join(", ")}`, text: [header(ja, true), ...lines].join("\n") };
}

/** SE4: an open clock or reset of a new block, with the ones its connected streams use; never connected by the app. */
export function openPinsHint(hints: readonly string[], ja: boolean): string {
	return hints.map((raw) => {
		const [kind, pin = "", sources = ""] = raw.split("\t");
		const list = sources.split(",").filter(Boolean);
		const rel = pin.replace(/^\//, "");
		if (!list.length) return kind === "clock"
			? `- ${pin}: ${ja ? "つないだストリームにクロックの指定がありません。bd_info から選んでください。" : "no connected stream names a clock; choose one from bd_info."}`
			: `- ${pin}: ${ja ? "つないだストリームにリセットの指定がありません。bd_info から選んでください。" : "no connected stream names a reset; choose one from bd_info."}`;
		const lines = list.map((s) => `connect ${rel} ${s}`).join(list.length > 1 ? (ja ? " または " : " or ") : "");
		return ja
			? `- ${pin}: このブロックにつないだストリームは ${list.join("、")} を使っています (${lines})。`
			: `- ${pin}: the streams connected to this block use ${list.join(", ")} (${lines}).`;
	}).join("\n");
}

/** Folders that never hold the user's sources: generated output, copies and tool state. */
const SKIP_DIRS = /^(\.agentbench|\.git|\.Xil|node_modules|runs|\.ip_user_files|.*\.(cache|runs|sim|gen|hw))$/i;
const HDL = /\.(v|sv|vhd|vhdl)$/i;

async function hdlFiles(root: string, dir = root, out: string[] = []): Promise<string[]> {
	const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
	for (const e of entries) {
		const full = path.join(dir, e.name);
		if (e.isDirectory()) { if (!SKIP_DIRS.test(e.name)) await hdlFiles(root, full, out); }
		else if (HDL.test(e.name)) out.push(full);
	}
	return out;
}

/**
 * SE4b: the file of each `add module` line, from the open folder. Exactly one Verilog file must define the module; two
 * are both named, a SystemVerilog or VHDL one gets a wrapper suggestion, none gets the modules that are there. A file
 * the project already has stays as it is (an empty file argument); another is added by its path, the same on the copy
 * and on the project, so both resolve alike.
 */
export async function resolveModules(lines: EditLine[], workspace: string, projectFiles: readonly string[], ja: boolean): Promise<{ ok: true; lines: EditLine[]; added: string[] } | { ok: false; text: string }> {
	const modules = lines.filter((l) => l.kind === "module");
	if (!modules.length) return { ok: true, lines, added: [] };
	const ws = path.resolve(workspace);
	const files = await hdlFiles(ws);
	const defines = new Map<string, string[]>();
	for (const f of files) {
		const text = await readFile(f, "utf8").catch(() => "");
		const names = /\.vhdl?$/i.test(f) ? [...text.matchAll(/^\s*entity\s+(\w+)\s+is\b/gim)].map((m) => m[1]!) : [...text.matchAll(/^\s*module\s+(\w+)/gm)].map((m) => m[1]!);
		for (const n of names) defines.set(n, [...(defines.get(n) ?? []), f]);
	}
	const inProject = new Set(projectFiles.map((f) => path.resolve(f).toLowerCase()));
	const rel = (f: string) => path.relative(ws, f).replace(/\\/g, "/");
	const problems: string[] = [];
	const added: string[] = [];
	const out = lines.map((l) => {
		if (l.kind !== "module") return l;
		const [name = ""] = l.args;
		const found = defines.get(name) ?? [];
		const verilog = found.filter((f) => /\.v$/i.test(f));
		if (verilog.length === 1) {
			const f = verilog[0]!;
			if (/[{}\\$[\]"]/.test(f.replace(/\\/g, "/"))) { problems.push(`${at(l.no, ja)}${ja ? `${rel(f)} のパスには使えない文字があります。` : `the path of ${rel(f)} has characters the list cannot pass.`}`); return l; }
			const known = inProject.has(path.resolve(f).toLowerCase());
			if (!known) added.push(rel(f));
			return { ...l, args: [name, l.args[1]!, known ? "" : path.resolve(f).replace(/\\/g, "/")] };
		}
		if (verilog.length > 1) problems.push(`${at(l.no, ja)}${ja ? `モジュール ${name} を定義する Verilog ファイルが複数あります: ${verilog.map(rel).join("、")}。1 つにしてください。` : `more than one Verilog file defines module ${name}: ${verilog.map(rel).join(", ")}. Keep one.`}`);
		else if (found.length) problems.push(`${at(l.no, ja)}${ja ? `${name} は ${found.map(rel).join("、")} にあり、Verilog (.v) ではありません。Vivado はモジュールブロックの最上位に SystemVerilog を受け付けません。それをインスタンス化する小さな Verilog ラッパーを書き、そのラッパーを追加してください。` : `${name} is in ${found.map(rel).join(", ")}, which is not Verilog (.v). Vivado does not take SystemVerilog as the top file of a module block. Write a small Verilog wrapper that instantiates it, then add the wrapper.`}`);
		else {
			const near = closest(name, [...defines.keys()], 3);
			problems.push(`${at(l.no, ja)}${ja ? `開いているフォルダーに module ${name} を定義する Verilog ファイルがありません。${near.length ? `あるモジュール: ${near.join("、")}` : "先に .v ファイルとして書いてください。"}` : `no Verilog file in the open folder defines module ${name}. ${near.length ? `Modules there: ${near.join(", ")}` : "Write it first, as a .v file."}`}`);
		}
		return l;
	});
	if (problems.length) return { ok: false, text: [header(ja, false), ...problems].join("\n") };
	return { ok: true, lines: out, added };
}

/** SE4b: what the card says about a list beyond the difference: files it adds to the project and new outside pins. */
export function editNotes(lines: readonly EditLine[], added: readonly string[], ja: boolean): string[] {
	const ports = lines.filter((l) => l.kind === "port").map((l) => `/${l.args[1]!.replace(/^\//, "")}`);
	return [
		...(added.length ? [ja ? `この変更でプロジェクトに追加するファイル (開いているフォルダーから): ${added.join("、")}` : `Files this change adds to the project (from the open folder): ${added.join(", ")}`] : []),
		...(ports.length ? [ja
			? `新しい外部ピン ${ports.join("、")}: 制約ファイル (.xdc) でそれぞれのピン位置を指定してください。手書きの最上位ラッパーがあれば、そこにも追加が必要です。アプリは位置を決めません。`
			: `New outside pins ${ports.join(", ")}: give each its location in the constraints file (.xdc), and add it to a hand-written top-level wrapper if the project has one. The app does not choose a location.`] : []),
	];
}
