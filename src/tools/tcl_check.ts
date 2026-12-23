// RV6: run a Tcl script the agent wrote in Tcl's safe interpreter, so plain-Tcl logic (reading a timing report, matching
// lines, printing values) can be checked without Vivado. Offered only when the user turns on "Safe Tcl check" in Settings.
//
// tclsh starts a small driver in an empty temporary folder. The driver creates `interp create -safe` and runs the
// script inside it. Tcl's safe interpreter has no exec, socket, source, load, cd, glob or file commands. The driver adds
// back only:
//   open  read-only, and whatever *.rpt the script names, it gets the harness's sample report (never the named file)
//   file  exists/isfile/readable (true for *.rpt) and the pure path commands tail/dirname/extension/rootname/join/split
//   exit  ends the run with that code
// A command Vivado defines (open_run, report_timing_summary, get_cells, ...) stops the run as "not checkable here", never
// "failed". A time limit inside the interpreter and a process timeout outside it stop a script that does not finish.
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ToolContext, ToolOutput, ToolSpec } from "../types.ts";
import { resolveInWorkspace } from "./paths.ts";

export const TCL_CHECK_SECONDS = 10;

/** A made-up routed design in the layout of a Vivado report_timing_summary file. Generic values; no task's report. */
export const SAMPLE_TIMING_REPORT = `Copyright 1986-2022 Xilinx, Inc. All Rights Reserved.
------------------------------------------------------------------------------------------------
| Tool Version      : Vivado (sample report supplied by tcl_check)
| Command           : report_timing_summary -file sample_timing_summary.rpt
| Design            : sample_top
| Design State      : Routed
------------------------------------------------------------------------------------------------

Timing Summary Report

------------------------------------------------------------------------------------------------
| Design Timing Summary
| ---------------------
------------------------------------------------------------------------------------------------

    WNS(ns)      TNS(ns)  TNS Failing Endpoints  TNS Total Endpoints      WHS(ns)      THS(ns)  THS Failing Endpoints  THS Total Endpoints     WPWS(ns)     TPWS(ns)  TPWS Failing Endpoints  TPWS Total Endpoints
    -------      -------  ---------------------  -------------------      -------      -------  ---------------------  -------------------     --------     --------  ----------------------  --------------------
      0.412        0.000                      0                 2184        0.031        0.000                      0                 2184        1.750        0.000                       0                   905


All user specified timing constraints are met.


------------------------------------------------------------------------------------------------
| Clock Summary
| -------------
------------------------------------------------------------------------------------------------

Clock       Waveform(ns)       Period(ns)      Frequency(MHz)
-----       ------------       ----------      --------------
clk_main    {0.000 2.500}      5.000           200.000
clk_axi     {0.000 5.000}      10.000          100.000


------------------------------------------------------------------------------------------------
| Intra Clock Table
| -----------------
------------------------------------------------------------------------------------------------

Clock             WNS(ns)      TNS(ns)  TNS Failing Endpoints  TNS Total Endpoints      WHS(ns)      THS(ns)  THS Failing Endpoints  THS Total Endpoints     WPWS(ns)     TPWS(ns)  TPWS Failing Endpoints  TPWS Total Endpoints
-----             -------      -------  ---------------------  -------------------      -------      -------  ---------------------  -------------------     --------     --------  ----------------------  --------------------
clk_main            0.412        0.000                      0                 1630        0.031        0.000                      0                 1630        1.750        0.000                       0                   702
clk_axi             3.208        0.000                      0                  554        0.054        0.000                      0                  554        4.500        0.000                       0                   203
`;

/** The sample's Design Timing Summary values (ns), to compare what a script prints with what the report says. */
const SAMPLE_VALUES: Record<string, number> = { WNS: 0.412, TNS: 0, WHS: 0.031, THS: 0 };
const SAMPLE_LINE_EN = "The sample report's Design Timing Summary has WNS 0.412 ns, TNS 0.000 ns, WHS 0.031 ns and THS 0.000 ns.";
const SAMPLE_LINE_JA = "サンプルレポートの Design Timing Summary は WNS 0.412 ns、TNS 0.000 ns、WHS 0.031 ns、THS 0.000 ns です。";

/**
 * Output lines that name WNS, TNS, WHS or THS but show no number for it, or a number the sample does not have (in ns,
 * or ps as 1000×). A script that ran without error but printed these did not read the sample report correctly.
 */
export function sampleMismatches(stdout: string): string[] {
	const found: string[] = [];
	for (const line of stdout.split(/\r?\n/)) {
		for (const m of line.matchAll(/\b(WNS|TNS|WHS|THS)\b(?:\s*\(ns\))?/g)) {
			const term = m[1]!;
			if (found.some((f) => f.startsWith(`${term} `))) continue;
			// The value is what follows the term up to the next term on the line.
			const rest = line.slice(m.index! + m[0].length).split(/\b(?:WNS|TNS|WHS|THS)\b/)[0]!;
			const num = /[-+]?\d+(?:\.\d+)?/.exec(rest)?.[0];
			if (num === undefined) found.push(`${term} no number`);
			else if (![1, 1000].some((scale) => Math.abs(Number(num) - SAMPLE_VALUES[term]! * scale) < 0.0015 * scale)) found.push(`${term} ${num}`);
		}
	}
	return found;
}

/** Commands of Vivado or a simulator (ModelSim/Questa, xsim); plain tclsh does not have them. */
const VIVADO_COMMANDS = ["vsim", "vlog", "vcom", "vlib", "vmap", "vdel", "quit", "run", "restart", "add", "add_wave", "add_force", "log_wave", "open_vcd", "log_vcd", "close_vcd", "xsim", "xvlog", "xvhdl", "xelab", "open_project", "close_project", "open_run", "open_checkpoint", "close_design", "current_design", "current_project", "current_instance", "report_timing", "report_timing_summary", "report_utilization", "report_clock_interaction", "report_drc", "report_methodology", "report_power", "report_route_status", "report_clocks", "get_cells", "get_nets", "get_pins", "get_ports", "get_clocks", "get_timing_paths", "get_property", "set_property", "get_runs", "get_files", "get_designs", "read_verilog", "read_vhdl", "read_xdc", "read_checkpoint", "synth_design", "opt_design", "place_design", "phys_opt_design", "route_design", "write_bitstream", "write_checkpoint", "launch_runs", "wait_on_run", "reset_run", "create_project", "add_files", "update_compile_order", "create_clock", "create_generated_clock", "set_false_path", "set_input_delay", "set_output_delay", "set_max_delay", "set_msg_config", "get_msg_config", "start_gui", "version"];
const VIVADO_PREFIX = "^(get|report|open|close|read|write|launch|wait_on|reset|create|current|synth|opt|place|route|phys_opt)_";
/** Commands Tcl's safe interpreter hides: calling one is an escape attempt, reported as blocked. */
const HIDDEN = ["exec", "socket", "source", "load", "unload", "cd", "pwd", "glob"];

const DRIVER = String.raw`lassign $argv script_path sample_path notes_path seconds
set f [open $script_path r]; fconfigure $f -encoding utf-8; set code [read $f]; close $f
set notes [open $notes_path w]
proc note {args} { global notes; puts $notes [string map {"\n" " "} [join $args " "]]; flush $notes }
set safe [interp create -safe]
interp share {} stdout $safe
interp share {} stderr $safe
interp limit $safe time -seconds [expr {[clock seconds] + $seconds}] -granularity 1
proc refuse {what} { note BLOCKED $what; return -code error "tcl_check: $what is not allowed in Tcl safe mode" }
proc report_name {name} { string match -nocase {*.rpt} $name }
proc safe_open {name {mode r} args} {
	global sample_path safe
	if {$mode ni {r rb RDONLY {RDONLY BINARY}}} { refuse "opening $name for writing" }
	if {![report_name $name]} { refuse "reading $name (only a timing report, *.rpt, can be read here)" }
	note SAMPLE $name
	set ch [open $sample_path r]
	interp transfer {} $ch $safe
	return $ch
}
proc safe_file {sub args} {
	switch -- $sub {
		exists - isfile - readable { return [expr {[llength $args] == 1 && [report_name [lindex $args 0]]}] }
		tail - dirname - extension - rootname - join - split { return [file $sub {*}$args] }
		default { refuse "file $sub" }
	}
}
proc safe_exit {{status 0}} { flush stdout; flush stderr; note EXIT $status; exit $status }
set vivado {@VIVADO@}
set hidden {@HIDDEN@}
proc safe_unknown {name args} {
	global vivado hidden
	if {$name in $hidden} { refuse $name }
	if {$name in $vivado || [regexp {@PREFIX@} $name]} { note VIVADO $name; return -code error "@@vivado $name" }
	return -code error "invalid command name \"$name\""
}
interp alias $safe open {} safe_open
interp alias $safe file {} safe_file
interp alias $safe exit {} safe_exit
interp alias $safe unknown {} safe_unknown
interp eval $safe {set argv [list sample_timing_summary.rpt]; set argc 1; set argv0 script.tcl}
# The script is caught inside the safe interpreter, so -errorline counts the script's own lines. Only the time limit,
# which the limited interpreter cannot catch, arrives here as an error.
set rc [catch {interp eval $safe [list catch $code ::__tcl_check_msg ::__tcl_check_opts]} inner]
flush stdout; flush stderr
if {$rc == 1} { note ERROR $inner; exit 1 }
if {$inner == 1} {
	set opts [interp eval $safe {set ::__tcl_check_opts}]
	note LINE [expr {[dict exists $opts -errorline] ? [dict get $opts -errorline] : 0}]
	note ERROR [interp eval $safe {set ::__tcl_check_msg}]
	exit 1
}
exit 0
`.replace("@VIVADO@", VIVADO_COMMANDS.join(" ")).replace("@HIDDEN@", HIDDEN.join(" ")).replace("@PREFIX@", VIVADO_PREFIX);

type Notes = { blocked: string[]; vivado?: string; sample: string[]; exit?: number; line?: number; error?: string };
function readNotes(text: string): Notes {
	const notes: Notes = { blocked: [], sample: [] };
	for (const line of text.split(/\r?\n/)) {
		const [kind, ...rest] = line.split(" ");
		const value = rest.join(" ");
		if (kind === "BLOCKED") notes.blocked.push(value);
		else if (kind === "VIVADO") notes.vivado ??= value;
		else if (kind === "SAMPLE" && !notes.sample.includes(value)) notes.sample.push(value);
		else if (kind === "EXIT") notes.exit = Number(value);
		else if (kind === "LINE") notes.line = Number(value);
		else if (kind === "ERROR") notes.error = value;
	}
	return notes;
}

/** The script's own output, last lines kept. */
function shownOutput(stdout: string, stderr: string, ja: boolean): string[] {
	const keep = (text: string) => {
		const lines = text.replace(/\r\n?/g, "\n").replace(/\n+$/, "").split("\n").filter((line, i, all) => all.length > 1 || line !== "");
		return lines.length > 40 ? [ja ? `（先頭 ${lines.length - 40} 行は省略）` : `(first ${lines.length - 40} lines not shown)`, ...lines.slice(-40)] : lines;
	};
	const out = keep(stdout).map((line) => line.slice(0, 300));
	const err = keep(stderr).map((line) => line.slice(0, 300));
	if (!out.length && !err.length) return [ja ? "出力: （なし）" : "Output: (none)"];
	return [...(out.length ? [ja ? "出力:" : "Output:", ...out] : []), ...(err.length ? [ja ? "stderr への出力:" : "Output on stderr:", ...err] : [])];
}

/** Runs one workspace .tcl file in Tcl safe mode against the sample report. */
export async function runTclCheck(ctx: ToolContext, relPath: string, { seconds = TCL_CHECK_SECONDS } = {}): Promise<ToolOutput> {
	const ja = ctx.ja === true;
	const target = resolveInWorkspace(ctx.workspace, relPath);
	if (!target.ok) return { ok: false, text: target.text };
	const rel = target.rel;
	if (!/\.tcl$/i.test(rel)) return { ok: false, text: ja ? `tcl_check は .tcl ファイルだけを実行します（${rel} は対象外です）。` : `tcl_check runs .tcl files only; ${rel} is not one.` };
	const info = await stat(target.abs).catch(() => undefined);
	if (!info?.isFile()) return { ok: false, text: ja ? `ファイルが見つかりません: ${rel}` : `File not found: ${rel}` };
	if (info.size > 512 * 1024) return { ok: false, text: ja ? `${rel} は大きすぎて確認できません（512 KB まで）。` : `${rel} is too large to check here (512 KB at most).` };
	const dir = await mkdtemp(path.join(os.tmpdir(), "tcl-check-"));
	try {
		await writeFile(path.join(dir, "driver.tcl"), DRIVER);
		await writeFile(path.join(dir, "script.tcl"), await readFile(target.abs));
		await writeFile(path.join(dir, "sample_timing_summary.rpt"), SAMPLE_TIMING_REPORT);
		const args = ["driver.tcl", "script.tcl", "sample_timing_summary.rpt", "notes.txt", String(seconds)];
		let r = await ctx.exec("tclsh", args, { cwd: dir, timeoutMs: (seconds + 5) * 1000, signal: ctx.signal });
		// Some installs name it by version only.
		for (const name of ["tclsh8.6", "tclsh86", "tclsh9.0"]) if (r.notFound) r = await ctx.exec(name, args, { cwd: dir, timeoutMs: (seconds + 5) * 1000, signal: ctx.signal });
		if (r.notFound) return { ok: false, text: ja ? "tcl_check は使えません: このマシンに tclsh がインストールされていません。" : "tcl_check is unavailable: tclsh is not installed on this machine." };
		const notes = readNotes(await readFile(path.join(dir, "notes.txt"), "utf8").catch(() => ""));
		const output = shownOutput(r.stdout, r.stderr, ja);
		const scope = ja ? "確認できるのはプレーンな Tcl の部分だけで、Vivado での実行ではありません。" : "This checks the plain-Tcl part only, not a Vivado run.";
		const sample = notes.sample.length ? [ja ? `スクリプトは ${notes.sample.join(", ")} を開きました。代わりにサンプルレポートを読みました。` : `It opened ${notes.sample.join(", ")}; the sample report was read instead.`] : [];
		const at = notes.line ? (ja ? `（${notes.line} 行目）` : ` (line ${notes.line})`) : "";
		if (r.timedOut || /time limit exceeded/.test(notes.error ?? "")) {
			return { ok: false, text: [ja ? `${rel} は ${seconds} 秒以内に終わらなかったため、停止しました（stopped after ${seconds} s）。` : `${rel} did not finish and was stopped after ${seconds} s.`, ...output].join("\n") };
		}
		if (notes.blocked.length) {
			return { ok: false, text: [ja ? `${rel} は Tcl のセーフモードで許可されていない操作をしようとしました（not allowed in Tcl safe mode）: ${notes.blocked.join("; ")}。ここではサンプルのタイミングレポート（*.rpt）を読むことと出力することだけができます。` : `${rel} tried something that is not allowed in Tcl safe mode: ${notes.blocked.join("; ")}. Here a script can only read the sample timing report (*.rpt) and print.`, ...output].join("\n") };
		}
		if (notes.vivado) {
			return { ok: true, text: [ja ? `ここでは確認できません: ${rel} は ${notes.vivado}${at} を呼んでいます。これは Vivado やシミュレーターの中にしかないコマンドです。ここで動くのはプレーンな Tcl だけです。` : `Not checkable here: ${rel} calls ${notes.vivado}${at}, a Vivado or simulator command that exists only inside that tool. Only plain Tcl runs here.`, ...sample, ...output].join("\n") };
		}
		if (notes.error !== undefined) {
			return { ok: false, text: [ja ? `${rel} は${notes.line ? ` ${notes.line} 行目で` : ""} Tcl エラー（Tcl error）で止まりました: ${notes.error}` : `${rel} stopped with a Tcl error${notes.line ? ` at line ${notes.line}` : ""}: ${notes.error}`, ...sample, ...output].join("\n") };
		}
		const code = notes.exit ?? r.code ?? 1;
		if (code !== 0) return { ok: false, text: [ja ? `${rel} は終了コード ${code} で終わりました。${scope}` : `${rel} exited with code ${code}. ${scope}`, ...sample, ...output].join("\n") };
		const reference = sample.length || /\b(?:WNS|TNS|WHS|THS)\b/.test(r.stdout) ? [ja ? SAMPLE_LINE_JA : SAMPLE_LINE_EN] : [];
		const wrong = sampleMismatches(r.stdout);
		if (wrong.length) {
			const list = wrong.map((w) => w.replace(/ no number$/, ja ? " に数値がありません" : " printed no number").replace(/^(\w+) ([-+\d.]+)$/, ja ? "$1 が $2" : "$1 printed $2")).join(ja ? "、" : ", ");
			return { ok: false, text: [ja ? `${rel} は実行できました（終了コード 0）が、出力がサンプルレポートと合いません（does not match the sample report）: ${list}。` : `${rel} ran (exit code 0), but its output does not match the sample report: ${list}.`, ...reference, ...sample, ...output].join("\n") };
		}
		return { ok: true, text: [ja ? `${rel} を Tcl のセーフモードでサンプルのタイミングレポートに対して実行しました（終了コード 0）。${scope}` : `Ran ${rel} in Tcl safe mode against a sample timing report (exit code 0). ${scope}`, ...reference, ...sample, ...output].join("\n") };
	} finally {
		await rm(dir, { recursive: true, force: true }).catch(() => undefined);
	}
}

/**
 * True when the result is from a script that ran (it passed, failed, exited non-zero, was blocked or timed out), so the
 * turn verdict counts it as a check. "Not checkable here", "unavailable" and a wrong path are not checks.
 */
export function tclCheckRan(result: string): boolean {
	const head = result.split("\n", 1)[0] ?? "";
	return /^Ran \S.* in Tcl safe mode against a sample timing report|^.+? (?:stopped with a Tcl error|exited with code \d+\.|tried something that is not allowed in Tcl safe mode|did not finish and was stopped after|ran \(exit code 0\), but its output does not match the sample report)/.test(head)
		|| /^.+? (?:を Tcl のセーフモードでサンプルのタイミングレポートに対して実行しました|は(?: \d+ 行目で)? Tcl エラー（Tcl error）で止まりました|は終了コード \d+ で終わりました|は Tcl のセーフモードで許可されていない操作|は \d+ 秒以内に終わらなかった|は実行できました（終了コード 0）が、出力がサンプルレポートと合いません)/.test(head);
}

export const tclCheck: ToolSpec = {
	name: "tcl_check",
	summary: "Run a .tcl script in Tcl safe mode against a sample Vivado timing report: checks plain-Tcl parsing, not Vivado commands.",
	args: [{ name: "path", type: "string", required: true, help: ".tcl file to run; the script gets the sample report path as argv and any *.rpt it opens is the sample" }],
	async run(args, ctx) {
		return runTclCheck(ctx, String(args.path ?? ""));
	},
};

/** The session's tools with tcl_check added when the user turned it on (and only once). */
export function withTclCheck(specs: ToolSpec[], enabled: boolean | undefined): ToolSpec[] {
	return enabled === true && !specs.some((spec) => spec.name === tclCheck.name) ? [...specs, tclCheck] : specs;
}
