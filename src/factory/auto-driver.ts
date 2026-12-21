/**
 * REL3-A3: the harness-owned simulation driver copied into an automatic factory candidate as
 * checks/bench-auto-sim.mjs. It takes one literal check name and reads its file lists from the sealed
 * checks/bench-auto.json, so neither the model nor the request supplies a shell string.
 *
 * A check passes only when Icarus compiles and the simulation exits cleanly, prints a success marker and
 * prints no failure marker. A silent or empty simulation is not evidence of correct behavior.
 */
export const AUTO_DRIVER_PATH = "checks/bench-auto-sim.mjs";
export const AUTO_CONFIG_PATH = "checks/bench-auto.json";
/** REL3-A6 S1: where the baseline records the project bench that showed the reported problem on the unmodified design. */
export const AUTO_EVIDENCE_PATH = "factory/evidence/reproduction.json";
export const AUTO_INTEGRATE_TCL = "checks/bench-auto-integrate.tcl";
export const AUTO_BUILD_TCL = "checks/bench-auto-build.tcl";

import { QUEUE_EVALUATOR_SOURCE } from "./queue-contract.ts";

/**
 * REL3-H4: Tcl that runs the candidate project's own active synthesis run and, for impl or bitstream, its active
 * implementation run, in project mode, so the project's sources, constraints, part and run settings all apply.
 * Never a generic RTL-only build. Reports go to factory/reports/, which is evidence for the harness checks and never applied.
 */
export function buildTcl(xpr: string): string {
	if (/[{}\\]/.test(xpr)) throw new Error(`${xpr} cannot be passed to Vivado safely.`);
	return [
		"# Agent Bench automatic factory: run this candidate project's own Vivado runs. Arguments: synth, impl or bitstream.",
		"set root [file normalize [file join [file dirname [file normalize [info script]]] ..]]",
		`set xpr [file join $root {${xpr}}]`,
		"set stage [lindex $argv 0]",
		'if {[lsearch -exact {synth impl bitstream} $stage] < 0} { error "stage must be synth, impl or bitstream" }',
		"set out [file join $root factory reports]",
		"file mkdir $out",
		"proc ab_log {run} { set f [file join [get_property DIRECTORY $run] runme.log]; if {[file exists $f]} { set h [open $f]; foreach l [split [read $h] \"\\n\"] { if {[string match {ERROR:*} $l] || [string match {CRITICAL WARNING:*} $l]} { puts $l } }; close $h } }",
		"open_project $xpr",
		"set synth [current_run -synthesis]",
		'puts "AB_RUN synth [get_property NAME $synth] [get_property PART $synth]"',
		"reset_run $synth",
		"launch_runs $synth -jobs 4",
		"wait_on_run $synth",
		'if {[get_property PROGRESS $synth] ne "100%"} { ab_log $synth; puts "AB_STAGE synth failed"; close_project; exit 1 }',
		"open_run $synth -name ab_synth",
		"report_utilization -file [file join $out post_synth_utilization.rpt]",
		"report_timing_summary -file [file join $out post_synth_timing_summary.rpt]",
		"close_design",
		'puts "AB_STAGE synth ok"',
		'if {$stage ne "synth"} {',
		"\tset impl [current_run -implementation]",
		'\tputs "AB_RUN impl [get_property NAME $impl]"',
		'\tif {$stage eq "bitstream"} { launch_runs $impl -to_step write_bitstream -jobs 4 } else { launch_runs $impl -jobs 4 }',
		"\twait_on_run $impl",
		'\tif {[get_property PROGRESS $impl] ne "100%"} { ab_log $impl; puts "AB_STAGE impl failed"; close_project; exit 1 }',
		"\topen_run $impl -name ab_impl",
		"\treport_timing_summary -max_paths 10 -report_unconstrained -file [file join $out timing_summary.rpt]",
		"\treport_route_status -file [file join $out route_status.rpt]",
		"\treport_drc -file [file join $out drc.rpt]",
		"\treport_utilization -file [file join $out utilization.rpt]",
		"\tclose_design",
		'\tputs "AB_STAGE impl ok"',
		'\tif {$stage eq "bitstream"} {',
		"\t\tset bits [glob -nocomplain -directory [get_property DIRECTORY $impl] *.bit]",
		'\t\tif {[llength $bits] != 1} { puts "AB_STAGE bitstream failed"; close_project; exit 1 }',
		"\t\tfile copy -force [lindex $bits 0] $out",
		'\t\tputs "AB_BITSTREAM [file tail [lindex $bits 0]]"',
		'\t\tputs "AB_STAGE bitstream ok"',
		"\t}",
		"}",
		"close_project",
		'puts "AB_DONE"',
		"",
	].join("\n");
}

/**
 * REL3-G4: Tcl with two modes. "add" puts new HDL files in the active design source set of the candidate's own
 * project and saves it. "check" opens it read-only and reports membership, compile order and the elaborated
 * instances, so the check verifies a fixed revision. It finds the candidate from its own location, so it holds
 * no absolute path. Every path is a braced Tcl list element.
 */
export function integrationTcl(xpr: string, add: string[], top: string, modules: string[]): string {
	const q = (p: string) => {
		if (/[{}\\]/.test(p)) throw new Error(`${p} cannot be passed to Vivado safely.`);
		return `{${p}}`;
	};
	return [
		"# Agent Bench automatic factory: add new HDL files to this candidate's own Vivado project and check them there.",
		"set root [file normalize [file join [file dirname [file normalize [info script]]] ..]]",
		`set xpr [file join $root ${q(xpr)}]`,
		`set files [list ${add.map((f) => `[file normalize [file join $root ${q(f)}]]`).join(" ")}]`,
		"set mode [lindex $argv 0]",
		'if {$mode ne "add" && $mode ne "check"} { error "mode must be add or check" }',
		'if {$mode eq "add"} {',
		"open_project $xpr",
		"set fs [current_fileset]",
		'puts "AB_FILESET [get_property NAME $fs]"',
		"foreach f $files {",
		'  if {[llength [get_files -quiet -of_objects $fs $f]] == 0} { add_files -norecurse -fileset $fs [list $f]; puts "AB_ADDED $f" } else { puts "AB_PRESENT $f" }',
		"}",
		"update_compile_order -fileset $fs",
		"close_project",
		'puts "AB_DONE"',
		"exit 0",
		"}",
		"open_project -read_only $xpr",
		"set fs [current_fileset]",
		'puts "AB_FILESET [get_property NAME $fs]"',
		'foreach f $files { set n [llength [get_files -quiet -of_objects $fs $f]]; puts "AB_MEMBER $n $f" }',
		'foreach f [get_files -compile_order sources -used_in synthesis -of_objects $fs] { puts "AB_ORDER $f" }',
		`synth_design -rtl -rtl_skip_mlo -top ${q(top)} -name ab_rtl`,
		`foreach m [list ${modules.map(q).join(" ")}] { set n [llength [get_cells -quiet -hierarchical -filter "REF_NAME == $m || ORIG_REF_NAME == $m"]]; puts "AB_INSTANCES $m $n" }`,
		"close_project",
		'puts "AB_DONE"',
		"",
	].join("\n");
}

export const AUTO_DRIVER_SOURCE = `import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const name = process.argv[2];
const config = JSON.parse(readFileSync(${JSON.stringify(AUTO_CONFIG_PATH)}, "utf8"));
const check = Object.hasOwn(config.checks, name) ? config.checks[name] : undefined;
const EVIDENCE = ${JSON.stringify(AUTO_EVIDENCE_PATH)};
${QUEUE_EVALUATOR_SOURCE}
function fail(message) {
	console.log("FAIL: " + message);
	process.exitCode = 1;
}
// A missing or broken tool is not evidence about the design or the bench: the workflow stops instead of asking a worker.
function failResult(result) {
	return fail((result.kind === "unavailable" ? "UNAVAILABLE: " : result.kind === "inconclusive" ? "INCONCLUSIVE: " : "") + result.reason);
}
// UI check 2026-12-21: a broken acceptance bench goes back to its writer; the RTL worker cannot edit it. A compile
// failure counts only when every error names a bench file: an RTL error, or a port the RTL changed, stays with the RTL.
function benchFault(result) {
	if (result.ok || result.kind !== "invalid" || (check.contract && result.queue?.verdict.kind === "mismatch")) return false;
	if (!/^compilation failed/.test(result.reason)) return true;
	const benches = check.files.map((file) => path.resolve(file).toLowerCase());
	const errors = result.text.split(/\\r?\\n/).filter((line) => /:\\d+:/.test(line) && !/:\\d+:\\s*warning\\b/i.test(line));
	return errors.length > 0 && errors.every((line) => {
		const at = /^(.*?\\.(?:sv|svh|v|vh)):\\d+:/i.exec(line.trim());
		return !!at && benches.includes(path.resolve(at[1]).toLowerCase()) && !/\\b(?:port|Unknown module type|Unable to bind)\\b/i.test(line);
	});
}
function show(result) {
	const text = (result.stdout ?? "") + (result.stderr ?? "");
	if (text) process.stdout.write(text.endsWith("\\n") ? text : text + "\\n");
	return text;
}
// REL3-A6: a repeated regression is bounded by its own passing baseline (same bench, top, simulator and folder),
// measured on the first passing run and kept outside the candidate. Without that baseline the configured bound applies.
// A debug route's baseline check runs the same benches on the unmodified design, so it shares the regression's record.
function baselineFile(top, benchFiles) {
	const h = createHash("sha256").update(JSON.stringify([process.cwd(), check.baseline ? "regression" : name, top]));
	for (const file of benchFiles) h.update(readFileSync(file));
	return path.join(tmpdir(), "agent-bench-sim-baselines", h.digest("hex") + ".json");
}
function adaptiveSeconds(top) {
	if (!check.adaptive) return { seconds: check.seconds };
	const file = baselineFile(top, check.files);
	const saved = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
	if (!saved || !(saved.seconds > 0)) return { seconds: check.seconds, record: file };
	const bound = Math.min(check.seconds, Math.max(check.adaptive.floorSeconds, Math.ceil(saved.seconds * check.adaptive.multiplier)));
	return { seconds: bound, note: bound < check.seconds ? " (adaptive: " + check.adaptive.multiplier + "x the " + saved.seconds.toFixed(2) + " s passing baseline, at least " + check.adaptive.floorSeconds + " s; configured " + check.seconds + " s)" : "" };
}
// REL3-A6 V1: Icarus lists each instance as S_<id> .scope module, "<instance>" "<module>" ..., S_<parent>; this gives the
// hierarchical paths of every instance of the target under the bench top.
function instancePaths(image, target) {
	const scopes = new Map();
	for (const m of readFileSync(image, "utf8").matchAll(/^(S_\\w+) \\.scope module, "([^"]*)" "([^"]+)"[^\\n]*?(?:, (S_\\w+))?;$/gm)) scopes.set(m[1], { name: m[2], module: m[3], parent: m[4] });
	const paths = [];
	for (const scope of scopes.values()) {
		if (scope.module !== target) continue;
		const parts = [];
		for (let at = scope; at; at = at.parent ? scopes.get(at.parent) : undefined) parts.unshift(at.name);
		paths.push(parts.join("."));
	}
	return paths;
}
// A harness-owned monitor, compiled as a second top: it reports the first change of each target input after time 0,
// telling changes while reset holds the design from changes outside reset, and the target's port values when the
// simulation stops. The bench never sees it, and its lines carry no failure or success words.
function monitorSource(paths, inputs, ports, reset) {
	const lines = ["module ab_activity_monitor;"];
	paths.forEach((p, i) => inputs.forEach((port, j) => {
		const held = reset && port !== reset.name ? p + "." + reset.name + " === 1'b" + (reset.activeLow ? "0" : "1") : "1'b0";
		lines.push("\\tbit seen_" + i + "_" + j + " = 0, held_" + i + "_" + j + " = 0;");
		lines.push("\\tinitial forever begin @(" + p + "." + port + "); if ($time > 0) begin if (" + held + ") begin if (!held_" + i + "_" + j + ") begin held_" + i + "_" + j + " = 1; $display(\\"AB_ACTIVITY_IN_RESET " + p + "." + port + " %0t\\", $time); end end else if (!seen_" + i + "_" + j + ") begin seen_" + i + "_" + j + " = 1; $display(\\"AB_ACTIVITY " + p + "." + port + " %0t\\", $time); end end end");
	}));
	if (paths.length === 1) lines.push("\\tfinal begin", ...ports.map((port) => "\\t\\t$display(\\"AB_FINAL " + port + " %b\\", " + paths[0] + "." + port + ");"), "\\tend");
	lines.push("endmodule", "");
	return lines.join("\\n");
}
// REL3-A6 C: a harness-owned queue monitor, compiled as one more top and bound to the contract's one instance. It samples every
// role port just before each rising clock edge and prints one AB_OBS line per sample (plus one AB_OBS_END sample of the values
// standing when the simulation stops, without a transfer). Only accept samples tagged by this invocation.
const observationTag = "AB_" + randomUUID().replaceAll("-", "") + "_";
function queuePorts(contract) {
	const r = contract.roles;
	return [...new Set([r.reset?.name, r.inValid, r.inReady?.name, r.inData, r.outValid?.name, r.outReady, r.outData].filter(Boolean))];
}
function queueMonitorSource(p, contract) {
	const ports = queuePorts(contract);
	const show = (tag) => "$display(\\"" + tag + " %0d" + ports.map((port) => " " + port + "=%b").join("") + "\\", n" + ports.map((port) => ", " + p + "." + port).join("") + ");";
	const params = Object.keys(contract.params).filter((name) => /^[a-zA-Z_]\\w*$/.test(name));
	const init = params.map((name) => 'initial $display("' + observationTag + 'PARAM ' + name + ' %0d", ' + p + '.' + name + ');');
	const flags = [contract.roles.outReady, contract.roles.inReady.name];
	const settled = '$strobe("' + observationTag + 'SETTLED %0d' + flags.map(name => ' ' + name + '=%b').join('') + '", n, ' + flags.map(name => p + '.' + name).join(', ') + ');';
	return ["module ab_queue_monitor;", "\\tint n = 0;", ...init, "\\talways @(posedge " + p + "." + contract.roles.clock + ") begin " + show(observationTag + "OBS") + " n++; " + settled + " end", "\\tfinal " + show(observationTag + "OBS_END"), "endmodule", ""].join("\\n");
}
// A fatal stop may supply the settled state between edges. A continuing bench cannot supply later evidence.
function queueRun(raw, contract, paths, top) {
	if (paths.length !== 1) return { verdict: { kind: "inconclusive", reason: "the contract's instance " + contract.module + " is not unique in " + top + " (" + paths.length + " found)" } };
	const lines = raw.split(/\\r?\\n/);
	const observed = new Map(lines.filter((line) => line.startsWith(observationTag + "PARAM ")).map((line) => line.split(" ").slice(1)));
	for (const [name, value] of Object.entries(contract.params)) {
		const expected = String(value).trim();
		if (!/^\\d+$/.test(expected) || !/^\\d+$/.test(observed.get(name) ?? "") || BigInt(observed.get(name)) !== BigInt(expected))
			return { verdict: { kind: "inconclusive", reason: "parameter " + name + " expected " + expected + " observed " + (observed.get(name) ?? "unknown") + " on " + paths[0] } };
	}
	const first = lines.findIndex((line) => FAILURE.test(line) && !/^AB_/.test(line));
	const sample = (line) => {
		if (!line.startsWith(observationTag)) return undefined;
		line = "AB_" + line.slice(observationTag.length);
		const m = /^(AB_OBS(?:_END)?|AB_SETTLED) (\\d+)((?: \\S+=\\S+)*)$/.exec(line);
		return m ? { end: m[1] === "AB_OBS_END", settled: m[1] === "AB_SETTLED", cycle: Number(m[2]), values: Object.fromEntries([...m[3].matchAll(/ (\\S+?)=(\\S+)/g)].map((v) => [v[1], v[2]])) } : undefined;
	};
	const all = lines.map((line, index) => ({ index, s: sample(line) })).filter((x) => x.s);
	let kept = all.filter((x) => !x.s.end);
	const end = all.find((x) => x.s.end);
	if (first >= 0) {
		const stopped = /^FATAL:/i.test(lines[first]) && !kept.some((x) => x.index > first);
		kept = kept.filter((x) => x.index < first);
		if (stopped && end) kept.push(end);
	} else if (end) kept.push(end); // a passing bench's final state (full after its last write) is observed too
	try {
		return { verdict: evaluateQueue(contract, kept.map((x) => x.s)), failed: first >= 0 };
	} catch (error) {
		return { verdict: { kind: "inconclusive", reason: "the queue evaluator failed: " + (error?.message ?? error) } };
	}
}
function simulate(files, top, seconds, target, note = "", monitor = undefined) {
	const dir = mkdtempSync(path.join(tmpdir(), "bench-auto-"));
	try {
		const image = path.join(dir, "sim.vvp");
		const include = config.include.flatMap((folder) => ["-I", path.resolve(folder)]);
		let compile = spawnSync("iverilog", ["-g2012", "-s", top, "-o", image, ...include, ...files.map((file) => path.resolve(file))], { encoding: "utf8", timeout: 120000 });
		const compiled = (compile.stdout ?? "") + (compile.stderr ?? "");
		// REL3-C1: every result has a kind. Only "mismatch" is functional evidence against the design; "invalid" and
		// "unavailable" say nothing about its behavior, and only "pass" is a pass.
		if (compile.error) return { ok: false, kind: "unavailable", text: compiled, reason: "could not run iverilog: " + compile.error.message };
		if (compile.status !== 0) return { ok: false, kind: "invalid", text: compiled, reason: "compilation failed for " + top };
		// REL3-A6: a bench with no instance of the design cannot show anything about it, whatever it prints.
		const instantiates = !target || [...readFileSync(image, "utf8").matchAll(/\\.scope module, "[^"]*" "([^"]+)"/g)].some((m) => m[1] === target);
		// An optional monitor (the baseline's) watches only benches that instantiate the target and judges no other.
		if (!instantiates && monitor?.optional) monitor = undefined;
		else if (!instantiates) {
			return { ok: false, kind: "invalid", text: compiled, reason: "the bench does not instantiate " + target + ", so it cannot exercise the design" };
		}
		const extra = [];
		if (monitor && target && monitor.inputs.length) {
			const paths = instancePaths(image, target);
			const source = path.join(dir, "ab_activity_monitor.sv");
			writeFileSync(source, monitorSource(paths, monitor.inputs, monitor.ports ?? [], monitor.reset));
			extra.push({ source, top: "ab_activity_monitor", what: "activity monitor", paths });
		}
		// REL3-A6 C: with a queue contract, the harness also observes the contract's one instance every cycle.
		const queuePaths = monitor?.contract && target ? instancePaths(image, monitor.contract.module) : undefined;
		if (queuePaths?.length === 1) {
			const source = path.join(dir, "ab_queue_monitor.sv");
			writeFileSync(source, queueMonitorSource(queuePaths[0], monitor.contract));
			extra.push({ source, top: "ab_queue_monitor", what: "queue monitor", paths: queuePaths });
		}
		if (extra.length) {
			compile = spawnSync("iverilog", ["-g2012", "-s", top, ...extra.flatMap((e) => ["-s", e.top]), "-o", image, ...include, ...files.map((file) => path.resolve(file)), ...extra.map((e) => e.source)], { encoding: "utf8", timeout: 120000 });
			if (compile.error || compile.status !== 0) return { ok: false, kind: "unavailable", text: (compile.stdout ?? "") + (compile.stderr ?? ""), reason: "the harness " + extra.map((e) => e.what).join(" and ") + " did not compile for " + extra.flatMap((e) => e.paths).join(", ") };
		}
		const simStart = Date.now();
		const sim = spawnSync("vvp", ["-n", image], { cwd: dir, encoding: "utf8", timeout: seconds * 1000 });
		const simSeconds = (Date.now() - simStart) / 1000;
		// The verdict reads the simulator's own output, never compiler messages.
		const raw = (sim.stdout ?? "") + (sim.stderr ?? "");
		// The per-cycle samples go to the evaluator only: they are neither verdict lines nor output for the worker.
		const queue = monitor?.contract && queuePaths ? queueRun(raw, monitor.contract, queuePaths, top) : undefined;
		const output = queue ? raw.split(/\\r?\\n/).filter((line) => !line.startsWith(observationTag)).join("\\n") : raw;
		// REL3-A6 D2: the verdict reads the output unaltered; only the reported text loses any AB_OVERLAP evidence the bench printed.
		const text = withoutOverlapMarks(compiled + output);
		const attach = (result) => queue ? { ...result, queue } : result;
		// REL3-A6: a bench that runs out of time after an edit is evidence about the design (it stalls), not a missing tool.
		if (sim.error && sim.error.code === "ETIMEDOUT") return attach({ ok: false, kind: "timeout", text, reason: "the bench did not reach $finish within " + seconds + " s" + note + ": the design may stall, for example a handshake or flag that never changes" });
		if (sim.error) return attach({ ok: false, kind: "unavailable", text, reason: "simulation did not finish: " + sim.error.message });
		// Icarus reports a misused system task (for example $fatal("...") without a finish number) as "ERROR: file:line:
		// $task's ... must be ..." when the bench loads, whether or not the check runs: a broken bench, not a failure.
		const misuse = /^ERROR: .+:\\d+: \\$\\w+'s .+ must be .*$/m.exec(output);
		if (misuse) return attach({ ok: false, kind: "invalid", text, reason: "Icarus rejected a system task call in the bench (" + misuse[0].replace(/^ERROR: .*?:\\d+: /, "") + ")" });
		// REL3-A6: a bench whose first verdict line says INCONCLUSIVE (its own coverage was not reached, for example) gives
		// no evidence about the design, so no worker is asked to change it.
		const verdictLine = output.split(/\\r?\\n/).find((line) => /\\bINCONCLUSIVE:/.test(line) || /\\b(?:FAIL(?:ED|URE)?|ERROR|FATAL|MISMATCH)\\b/i.test(line.replace(/^FATAL: .*?:\\d+: (?=INCONCLUSIVE:)/, "")));
		if (verdictLine && /\\bINCONCLUSIVE:/.test(verdictLine)) return attach({ ok: false, kind: "inconclusive", text, reason: withoutOverlapMarks(verdictLine.slice(verdictLine.indexOf("INCONCLUSIVE:") + 13).trim()) });
		// Failure evidence wins over any success line.
		if (/\\b(?:FAIL(?:ED|URE)?|ERROR|FATAL|MISMATCH)\\b/i.test(output)) return attach({ ok: false, kind: "mismatch", text, reason: "the bench reported a failure" });
		if (sim.status !== 0) return attach({ ok: false, kind: "invalid", text, reason: "simulation exited with " + sim.status + " without reporting a failure" });
		// Success is a whole marker line: PASS or PASSED (optionally after ALL or TESTS), then end of line or punctuation.
		// "NOT PASS", "pass count 0" and "PASSED 0 of 4" never count.
		if (!/^\\s*(?:ALL\\s+)?(?:TESTS?\\s+)?PASS(?:ED)?(?=\\s*(?:$|[:.!(,-]))/im.test(output)) return attach({ ok: false, kind: "invalid", text, reason: "no success marker; a silent simulation is not evidence" });
		return attach({ ok: true, kind: "pass", text, simSeconds });
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
// REL3-A6 V1: a failing reproducer is a failed simulation; whether it shows the reported problem is judged separately,
// from the first failure line the bench printed and from the harness monitor, never from the bench's own labels alone.
const FAILURE = /\\b(?:FAIL(?:ED|URE)?|ERROR|FATAL|MISMATCH)\\b/i;
const SUCCESS = /^\\s*(?:ALL\\s+)?(?:TESTS?\\s+)?PASS(?:ED)?(?=\\s*(?:$|[:.!(,-]))/i;
// A value as printed: an optional Verilog size and radix (8'hxx, 'b1z) or a 0x/0b prefix, then its digits.
const VALUE = "((?:\\\\d*'[sS]?[bBoOdDhH])?[0-9a-fA-FxXzZ?_]+|0[xXbB][0-9a-fA-FxXzZ_]+)";
function field(line, words) {
	return new RegExp("\\\\b(?:" + words + ")\\\\b\\\\s*(?:value\\\\s*)?[:=]?\\\\s*" + VALUE, "i").exec(line)?.[1];
}
function unknownOnly(value) {
	const digits = value.replace(/^\\d*'[sS]?[bBoOdDhH]/, "").replace(/^0[xXbB]/, "").replace(/_/g, "");
	return digits.length > 0 && /^[xXzZ?]+$/.test(digits);
}
function judgeReproduction(text) {
	const lines = text.split(/\\r?\\n/);
	const first = lines.findIndex((line) => FAILURE.test(line) && !/^AB_/.test(line));
	if (first < 0) return { kind: "inconclusive", reason: "no failure line was printed" };
	if (lines.slice(0, first).some((line) => SUCCESS.test(line))) return { kind: "invalid", reason: "the bench printed a success marker before its first failure" };
	const line = lines[first].trim();
	const expected = field(line, "expected|expect|exp|want(?:ed)?|should be");
	const observed = field(line, "observed|got|actual|saw|read");
	if (expected === undefined || observed === undefined) return { kind: "inconclusive", reason: "its first failure gives no expected and observed values; print check, cycle, expected and observed" };
	const inputs = check.inputs ?? [];
	if (inputs.length && !/^AB_ACTIVITY /m.test(text)) {
		return { kind: "invalid", reason: /^AB_ACTIVITY_IN_RESET /m.test(text) ? "the bench changed no input of " + check.target + " outside reset, so no transaction reached it" : "the bench never changed an input of " + check.target + " after time 0" };
	}
	if (unknownOnly(observed) && !check.unknowns) return { kind: "invalid", reason: "its first failure reads only unknown (x/z) values; drive inputs away from the sampling edge, after reset" };
	if (!unknownOnly(observed) && normalized(expected) === normalized(observed)) return { kind: "inconclusive", reason: "its first failure's expected and observed values are equal (" + observed + ")" };
	const names = (name) => new RegExp("(?:^|[^A-Za-z0-9_$])" + name.replace(/[$]/g, "\\\\$") + "(?![A-Za-z0-9_$])").test(line);
	const reported = check.reported ?? [];
	if (reported.length && !reported.some(names)) return { kind: "inconclusive", reason: "its first failure names none of the signals in the report (" + reported.join(", ") + ")" };
	// The design's own value of the one port the failure names, when the bench stopped at that failure ($fatal), must be
	// the value it reports. A made-up value, or one sampled before the clock edge updated it, differs.
	const named = (check.ports ?? []).filter(names);
	const stopped = /^FATAL: /.test(line);
	if (stopped && named.length === 1 && !unknownOnly(observed)) {
		const final = new RegExp("^AB_FINAL " + named[0].replace(/[$]/g, "\\\\$") + " ([01xzXZ]+)$", "m").exec(text)?.[1];
		if (final && /^[01]+$/.test(final)) {
			const actual = BigInt("0b" + final);
			const limit = (1n << BigInt(final.length)) - 1n;
			const options = candidates(observed);
			// A value wider than the port is a derived quantity (a count, for example), not the port's own value.
			if (options.length && options.some((v) => v <= limit) && !options.some((v) => v === actual)) {
				return { kind: "invalid", reason: "it reports " + named[0] + " observed " + observed + ", but " + named[0] + " was " + actual + " when the bench stopped; sample after the edge updates it" };
			}
		}
	}
	return { kind: "shown", line };
}
// REL3-A6 C: the queue contract's independent verdict on this run's own observations. A discrepancy for the contract's
// requirement is the only thing that links a failing bench to the reported problem; a pass, an unresolved instance or a stimulus
// that never fills the queue links nothing. Lines printed by the baseline avoid failure words, so the reasons are softened.
// The capacity requirement is shown to hold when the queue took the word at capacity-1 (the evaluator's pass requires it) and
// reached full. Other coverage (blocked writes at full, wraps, overlap) is reported, not required.
const DECISIVE = ["reachedFull"];
const soften = (text) => text.replace(/\\b(?:FAIL(?:ED|URE)?|ERROR|FATAL|MISMATCH)\\b/gi, "stop");
function linked(queue, contract) {
	const v = queue?.verdict;
	return v?.kind === "mismatch" && v.requirement === contract.requirement.id && v.concerns === "capacity" ? v : undefined;
}
function notLinked(queue, contract) {
	const v = queue?.verdict;
	if (!v) return "the harness observed no samples of " + contract.module;
	if (v.kind === "mismatch") return "its discrepancy on " + v.signal + " is not about the " + contract.requirement.id + " requirement";
	if (v.kind === "pass") return "the harness observations of " + contract.module + " show no " + contract.requirement.id + " discrepancy" + (queue.failed ? " up to the bench's first failure" : "");
	return v.kind + ": " + v.reason;
}
function acceptGate(queue, contract) {
	const v = queue?.verdict;
	if (!v) return "INCONCLUSIVE: the harness observed no samples of " + contract.module + ", so the " + contract.requirement.id + " requirement is not judged";
	if (v.kind === "mismatch") return withOverlap(v);
	if (v.kind !== "pass") return "INCONCLUSIVE: the " + contract.requirement.id + " requirement is not judged (" + v.kind + ": " + v.reason + ")";
	const lacking = v.missing.filter((item) => DECISIVE.includes(item));
	if (lacking.length) return "INCONCLUSIVE: the bench passes but never exercised " + lacking.join(", ") + ", so the " + contract.requirement.id + " requirement is not shown to hold";
	return undefined;
}
// REL3-A6 D2: on candidate acceptance only, the evaluator's first valid overlap before its mismatch follows the mismatch on
// one line of its own. Evidence for the review, not a verdict; a bench never supplies it (see withoutOverlapMarks).
function withOverlap(v) {
	const o = v.overlap;
	if (!o) return v.text;
	const bits = (side) => Object.entries(side).map(([port, bit]) => port + ":" + bit).join(",");
	return v.text + "\\nAB_OVERLAP cycle=" + o.cycle + " occupancy=" + o.occupancy + " clock=" + o.clock + " write=" + bits(o.write) + " read=" + bits(o.read);
}
// Bench-printed text only: a well-formed marker's payload is dropped and every remaining sentinel becomes inert. Anything
// else on the line, a failure word included, is kept. A payload holding a failure word is kept too, without its sentinel.
const overlapPayload = /AB_OVERLAP(?: cycle=\\S*)?(?: occupancy=\\S*)?(?: clock=\\S*)?(?: write=\\S*)?(?: read=\\S*)?/g;
function withoutOverlapMarks(text) {
	return text.split(/(\\r?\\n)/).map((line) => line.startsWith(observationTag) ? line : line.replace(overlapPayload, (m) => FAILURE.test(m) ? m : "AB_OVERLAP").replaceAll("AB_OVERLAP", "(bench overlap)")).join("");
}
function normalized(value) {
	return value.replace(/^\\d*'[sS]?[bBoOdDhH]/, "").replace(/^0[xX]/, "").replace(/_/g, "").replace(/^0+(?=.)/, "").toLowerCase();
}
// The values a printed token can stand for: one with an explicit radix, otherwise each radix its digits allow.
function candidates(value) {
	const digits = (text, radix) => {
		const clean = text.replace(/_/g, "").toLowerCase();
		if (!({ 2: /^[01]+$/, 8: /^[0-7]+$/, 10: /^[0-9]+$/, 16: /^[0-9a-f]+$/ })[radix].test(clean)) return [];
		let v = 0n;
		for (const c of clean) v = v * BigInt(radix) + BigInt(parseInt(c, 16));
		return [v];
	};
	const sized = /^\\d*'[sS]?([bBoOdDhH])(.+)$/.exec(value);
	if (sized) return digits(sized[2], { b: 2, o: 8, d: 10, h: 16 }[sized[1].toLowerCase()]);
	if (/^0[xX]/.test(value)) return digits(value.slice(2), 16);
	return [...digits(value, 10), ...digits(value, 16), ...digits(value, 2), ...(/^0[bB]/.test(value) ? digits(value.slice(2), 2) : [])];
}
// The design top elaborates with every added module somewhere beneath it: an unused file that compiles is not a delivered feature.
function elaborate(files, top, modules) {
	const dir = mkdtempSync(path.join(tmpdir(), "bench-auto-"));
	try {
		const image = path.join(dir, "elab.vvp");
		const include = config.include.flatMap((folder) => ["-I", path.resolve(folder)]);
		const compile = spawnSync("iverilog", ["-g2012", "-s", top, "-o", image, ...include, ...files.map((file) => path.resolve(file))], { encoding: "utf8", timeout: 120000 });
		show(compile);
		if (compile.error) return fail("could not run iverilog: " + compile.error.message);
		if (compile.status !== 0) return fail("elaboration failed for " + top);
		const scopes = readFileSync(image, "utf8");
		// Icarus lists each instance as .scope module, "<instance>" "<module>".
		const instantiated = new Set([...scopes.matchAll(/\\.scope module, "[^"]*" "([^"]+)"/g)].map((m) => m[1]));
		const missing = modules.filter((module) => !instantiated.has(module));
		if (missing.length) return fail(missing.join(", ") + " is not instantiated under " + top);
		console.log("BENCH_AUTO " + name + " PASS (" + modules.join(", ") + " under " + top + ")");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
// Only the harness's sealed Tcl runs, on the candidate's own project; the request never supplies a command.
function findVivado() {
	const exe = process.platform === "win32" ? "vivado.bat" : "vivado";
	if (process.env.VIVADO_BIN !== undefined) return existsSync(process.env.VIVADO_BIN) ? process.env.VIVADO_BIN : undefined;
	for (const dir of (process.env.PATH ?? "").split(path.delimiter)) if (dir && existsSync(path.join(dir, exe))) return path.join(dir, exe);
	const roots = process.platform === "win32" ? ["C:/AMDDesignTools", "C:/Xilinx", "D:/Xilinx"] : ["/opt/Xilinx", "/tools/Xilinx"];
	for (const root of roots) {
		const versions = existsSync(root) ? readdirSync(root).sort().reverse() : [];
		for (const version of versions) for (const sub of ["Vivado/bin", "Vivado/" + version + "/bin"]) {
			const candidate = path.join(root, version, sub, exe);
			if (existsSync(candidate)) return candidate;
		}
	}
	return undefined;
}
function integrate(spec) {
	const vivado = findVivado();
	if (!vivado && spec.mode === "add") {
		// Not a check: the simulation checks still run and report, and the required integration check says what is missing.
		console.log("Vivado was not found, so " + spec.xpr + " is unchanged. The integration check reports this.");
		return;
	}
	if (!vivado) return fail("UNAVAILABLE: Vivado was not found, so " + spec.add.join(", ") + " was not added to " + spec.xpr + " and Vivado did not elaborate it. The simulation checks are Icarus only.");
	const xprDir = path.dirname(path.resolve(spec.xpr));
	const xprName = path.basename(spec.xpr);
	const dir = mkdtempSync(path.join(tmpdir(), "bench-auto-viv-"));
	const backup = path.join(dir, "before");
	// Vivado also writes caches and state next to the project; only the .xpr change is kept for review.
	for (const entry of readdirSync(xprDir)) if (entry !== xprName) cpSync(path.join(xprDir, entry), path.join(backup, entry), { recursive: true });
	// Vivado rewrites the project's own absolute Path to this candidate copy; the reviewed change keeps the original.
	const pathAttr = /(<Project\\b[^>]*?\\sPath=")([^"]*)(")/;
	const originalPath = pathAttr.exec(readFileSync(path.resolve(spec.xpr), "utf8"))?.[2];
	try {
		const quote = (s) => process.platform === "win32" && /\\s/.test(s) ? '"' + s + '"' : s;
		const args = ["-mode", "batch", "-source", path.resolve(spec.script), "-tclargs", spec.mode, "-nojournal", "-log", path.join(dir, "vivado.log"), "-notrace"];
		const result = spawnSync(quote(vivado), args.map(quote), { cwd: dir, encoding: "utf8", timeout: spec.seconds * 1000, shell: process.platform === "win32", windowsHide: true });
		const text = (result.stdout ?? "") + (result.stderr ?? "");
		const lines = text.split(/\\r?\\n/);
		for (const line of lines) if (/^AB_|^(?:ERROR|CRITICAL WARNING):/.test(line)) console.log(line);
		if (result.error) return fail("could not run Vivado: " + result.error.message);
		const error = lines.find((line) => /^ERROR:/.test(line));
		if (result.status !== 0 || error || !lines.includes("AB_DONE")) return fail("Vivado did not finish " + (spec.mode === "add" ? "adding the file" : "the integration check") + (error ? ": " + error : " (exit " + result.status + ")"));
		if (spec.mode === "add") {
			console.log("Added to the active design source set of " + spec.xpr + "; the integration check verifies it after reopening.");
			return;
		}
		const norm = (p) => path.resolve(p).replace(/\\\\/g, "/").toLowerCase();
		const order = lines.filter((line) => line.startsWith("AB_ORDER ")).map((line) => norm(line.slice(9)));
		for (const file of spec.add) {
			const member = lines.find((line) => line.startsWith("AB_MEMBER ") && norm(line.replace(/^AB_MEMBER \\d+ /, "")) === norm(file));
			if (!member || member.startsWith("AB_MEMBER 0 ")) return fail(file + " is not in the active design source set after reopening " + spec.xpr);
		}
		// Vivado leaves an unused module out of the compile order, so the instance check names the cause first.
		for (const module of spec.modules) {
			const count = Number(lines.find((line) => line.startsWith("AB_INSTANCES " + module + " "))?.split(" ")[2] ?? 0);
			if (!(count > 0)) return fail(module + " is not instantiated under " + spec.top + " in Vivado's elaborated design");
		}
		for (const file of spec.add) if (!order.includes(norm(file))) return fail(file + " is not in the synthesis compile order of " + spec.xpr);
		console.log("BENCH_AUTO " + name + " PASS (" + spec.add.join(", ") + " in the active design source set of " + spec.xpr + "; " + spec.modules.join(", ") + " under " + spec.top + " in Vivado)");
	} finally {
		if (originalPath !== undefined && existsSync(path.resolve(spec.xpr))) {
			const xml = readFileSync(path.resolve(spec.xpr), "utf8");
			writeFileSync(path.resolve(spec.xpr), xml.replace(pathAttr, (_m, a, _b, c) => a + originalPath + c));
		}
		for (const entry of readdirSync(xprDir)) if (entry !== xprName) rmSync(path.join(xprDir, entry), { recursive: true, force: true });
		if (existsSync(backup)) cpSync(backup, xprDir, { recursive: true });
		rmSync(dir, { recursive: true, force: true });
	}
}
// REL3-H4: Vivado's own synthesis and implementation runs of the candidate's project copy, through the sealed Tcl.
// The project folder is restored afterwards, so only the reports under factory/reports/ remain for the harness checks.
function build(spec) {
	const vivado = findVivado();
	const stages = ["synth", ...(spec.stage !== "synth" ? ["impl"] : []), ...(spec.stage === "bitstream" ? ["bitstream"] : [])];
	// REL3-H1: the approved exclusions bind the build whatever stage argument reaches it.
	const refused = stages.filter((stage) => (spec.excluded ?? []).includes(stage));
	if (refused.length) return fail("the request ruled out " + refused.join(", ") + ", so this build was refused. Nothing was run.");
	if (!vivado) return fail("UNAVAILABLE: Vivado was not found, so " + stages.join(", ") + " did not run on " + spec.xpr + ". Nothing was built.");
	const xprDir = path.dirname(path.resolve(spec.xpr));
	const dir = mkdtempSync(path.join(tmpdir(), "bench-auto-viv-"));
	const backup = path.join(dir, "before");
	const keep = (entry) => path.resolve(xprDir, entry) === path.resolve("factory");
	for (const entry of readdirSync(xprDir)) if (!keep(entry)) cpSync(path.join(xprDir, entry), path.join(backup, entry), { recursive: true });
	const started = Date.now();
	try {
		const quote = (s) => process.platform === "win32" && /\\s/.test(s) ? '"' + s + '"' : s;
		const args = ["-mode", "batch", "-source", path.resolve(spec.script), "-tclargs", spec.stage, "-nojournal", "-log", path.join(dir, "vivado.log"), "-notrace"];
		const result = spawnSync(quote(vivado), args.map(quote), { cwd: dir, encoding: "utf8", timeout: spec.seconds * 1000, shell: process.platform === "win32", windowsHide: true });
		const lines = ((result.stdout ?? "") + (result.stderr ?? "")).split(/\\r?\\n/);
		for (const line of lines) if (/^AB_(?:RUN|STAGE|BITSTREAM) /.test(line) && !/ failed$/.test(line)) console.log(line);
		// A Tcl error (for example "Unknown exception ... while executing open_project") has no ERROR: prefix, so a
		// failure also shows the end of Vivado's output: the reason must reach the report, not only "did not complete".
		const problems = () => {
			for (const line of lines) if (/^(?:ERROR|CRITICAL WARNING):|^AB_STAGE .* failed$/.test(line)) console.log(line);
			const tail = lines.filter((line) => line.trim() && !/^(?:AB_|#|INFO:|\\s*\\*\\*)/.test(line)).slice(-6);
			if (tail.length) console.log("Vivado output ends with:\\n" + tail.join("\\n"));
		};
		if (result.error) return fail("could not run Vivado: " + result.error.message);
		for (const stage of stages) if (!lines.includes("AB_STAGE " + stage + " ok")) { problems(); return fail("Vivado " + stage + " did not complete on " + spec.xpr + (result.status !== 0 ? " (exit " + result.status + ")" : "")); }
		if (result.status !== 0 || !lines.includes("AB_DONE")) { problems(); return fail("Vivado did not finish (exit " + result.status + ")"); }
		if (spec.stage !== "bitstream") {
			const written = [];
			const look = (folder) => { for (const entry of readdirSync(folder, { withFileTypes: true })) { const full = path.join(folder, entry.name); if (entry.isDirectory()) look(full); else if (entry.name.toLowerCase().endsWith(".bit") && statSync(full).mtimeMs >= started) written.push(path.relative(xprDir, full)); } };
			look(xprDir);
			if (written.length) return fail("Vivado wrote a bitstream (" + written.join(", ") + ") although only " + stages.join(", ") + " was approved. It is discarded with the project folder.");
		}
		if (spec.stage === "bitstream") {
			const name = lines.find((line) => line.startsWith("AB_BITSTREAM "))?.slice(13);
			const bit = name ? path.resolve("factory", "reports", name) : undefined;
			const fresh = bit && existsSync(bit) && statSync(bit).size > 0 && statSync(bit).mtimeMs >= started;
			if (!fresh) return fail("no fresh bitstream from this build in factory/reports/");
		}
		console.log("BENCH_AUTO build PASS (" + stages.join(", ") + " completed by Vivado on " + spec.xpr + "; reports in factory/reports/)");
	} finally {
		for (const entry of readdirSync(xprDir)) if (!keep(entry)) rmSync(path.join(xprDir, entry), { recursive: true, force: true });
		if (existsSync(backup)) cpSync(backup, xprDir, { recursive: true });
		rmSync(dir, { recursive: true, force: true });
	}
}
// REL3-A6 repair feedback: the validated first failure, verbatim after its file prefix, for the runner to hand to the first
// repair. It is printed on its own line so the runner's 200-character cut never splits it from its bench.
function firstFailureLine(top, line) {
	return "first failure (" + top + "): " + line.replace(/^FATAL: .*?:\\d+: /, "").replace(/^FAIL(?:ED|URE)?:?\\s*/i, "").slice(0, 170);
}
// REL3-A6 S1: the project bench this run's baseline recorded as showing the reported problem, if any.
function reused() {
	if (!config.checks.baseline || !existsSync(EVIDENCE)) return undefined;
	const evidence = JSON.parse(readFileSync(EVIDENCE, "utf8"));
	return evidence.source === "baseline" ? evidence : undefined;
}
function acceptReused(evidence) {
	const baseline = config.checks.baseline;
	if (!baseline || !(baseline.tops ?? [baseline.top]).includes(evidence.top)) return fail("INCONCLUSIVE: the recorded reproduction names no project bench of this run");
	const changed = Object.keys(evidence.benches ?? {}).filter((file) => !existsSync(file) || createHash("sha256").update(readFileSync(file)).digest("hex") !== evidence.benches[file]);
	if (changed.length || !Object.keys(evidence.benches ?? {}).length) return fail("INCONCLUSIVE: " + (changed.join(", ") || "the recorded bench") + " changed after it showed the reported problem, so its result no longer applies");
	const design = config.design.filter((file) => existsSync(file));
	// REL3-A6 C: with a queue contract, the same run is also judged by the independent evaluator on the harness's own samples.
	const contract = check.contract ?? baseline.contract;
	const result = simulate([...design, ...baseline.files], evidence.top, baseline.seconds, contract?.module, "", contract ? { inputs: [], ports: [], contract } : undefined);
	show({ stdout: result.text });
	if (result.kind === "unavailable") return failResult(result);
	if (result.kind === "inconclusive") return fail("INCONCLUSIVE: " + evidence.top + ": " + result.reason);
	if (contract && result.queue?.verdict.kind === "mismatch") return fail(withOverlap(result.queue.verdict));
	if (!result.ok) return fail(evidence.top + ": " + result.reason);
	const gate = contract ? acceptGate(result.queue, contract) : undefined;
	if (gate) return fail(gate);
	console.log("BENCH_AUTO " + name + " PASS (" + evidence.top + ", the project bench that showed the reported problem on the unmodified design at the baseline" + (contract ? "; the independent " + contract.requirement.id + " check finds no discrepancy" : "") + ")");
}
function run() {
	if (!check) return fail("unknown check " + name);
	if (check.build) return build(check.build);
	if (check.integration) return integrate(check.integration);
	// A file the task adds does not exist before the implementer writes it, so the baseline runs without it.
	const design = config.design.filter((file) => existsSync(file) || !(config.added ?? []).includes(file));
	const files = [...design, ...check.files];
	// REL3-A6 S1: when the baseline reused a project bench as the reproduction, acceptance is that same bench, unchanged,
	// passing on the candidate. Its failure on the unmodified design was recorded at the baseline, so it is not rerun there.
	if (check.control) {
		const evidence = reused();
		if (evidence) return acceptReused(evidence);
	}
	const missing = files.filter((file) => !existsSync(file));
	if (missing.length) return fail("missing input " + missing.join(", "));
	let top = check.top;
	if (!top) top = /^\\s*module\\s+([A-Za-z_]\\w*)/m.exec(readFileSync(check.files[0], "utf8"))?.[1];
	if (!top) return fail("no module found in " + check.files[0]);
	if (check.modules) return elaborate(files, top, check.modules);
	if (check.reproduce) {
		// REL3-C1: the reproducer runs on the sealed original design and must report a mismatch there. A pass, a broken
		// bench or an unavailable simulator proves nothing about the reported problem, so no repair may start.
		const original = [...design.map((file) => config.original[file] ?? file).filter(Boolean), ...check.files];
const shown = simulate(original, top, check.seconds, check.target ?? check.contract?.module, "", { inputs: check.inputs ?? [], ports: check.ports ?? [], reset: check.reset, contract: check.contract });
		show({ stdout: shown.text });
		if (shown.kind === "unavailable") return failResult(shown);
		if (shown.ok) return fail("the reproducer passes on the unmodified design, so the reported problem is not shown. No RTL was changed.");
		if (shown.kind !== "mismatch") return fail("the reproducer could not show the reported problem (" + shown.kind + ": " + shown.reason + "). No RTL was changed.");
		const judged = judgeReproduction(shown.text);
		if (judged.kind !== "shown") return fail("the reproducer could not show the reported problem (" + judged.kind + ": " + judged.reason + "). No RTL was changed.");
			// REL3-A6 C: the bench's failure must be backed by the harness's own observations at or before that failure.
			const backing = check.contract ? linked(shown.queue, check.contract) : undefined;
			if (check.contract && !backing) return fail("the reproducer could not show the reported problem (contract: " + notLinked(shown.queue, check.contract) + "). No RTL was changed.");
			console.log("reproduced: the bench fails on the unmodified design (first failure: " + judged.line.replace(/^FATAL: .*?:\\d+: /, "").replace(/^FAIL(?:ED|URE)?:?\\s*/i, "").replace(FAILURE, "failure").slice(0, 160) + ")");
			if (backing) console.log("independent check: " + backing.text.slice(0, 170));
			console.log(firstFailureLine(top, judged.line));
		return;
	}
	// REL3-A6 V2: every self-checking bench of the project's active simulation set, not only its recorded top.
	// REL3-A6 S1: after the baseline, the project bench that showed the reported problem is the acceptance check, so
	// regression does not run it a second time.
	const evidence = !check.baseline ? reused() : undefined;
	const tops = (check.tops ?? [top]).filter((each) => each !== evidence?.top);
	let result;
	const failing = [];
	const texts = {};
	const queues = {};
for (const each of tops) {
		const limit = adaptiveSeconds(each);
		// The baseline watches the target's inputs and ports, so a failing bench can be judged as a reproduction.
			// REL3-A6 C: an acceptance check with a queue contract is also watched by the independent evaluator.
			const watch = check.baseline && check.target ? { inputs: check.inputs ?? [], ports: check.ports ?? [], reset: check.reset, optional: true, contract: check.contract }
				: check.contract ? { inputs: [], ports: [], contract: check.contract } : undefined;
			result = simulate(files, each, limit.seconds, watch ? (check.target ?? check.contract?.module) : undefined, limit.note, watch);
		// First line, so the workflow's failure text always carries it.
		const benchAtFault = name === "acceptance" && benchFault(result);
		if (benchAtFault) fail("BENCH INVALID: " + (tops.length > 1 ? each + ": " : "") + result.reason);
		show({ stdout: result.text });
		if (result.kind === "unavailable") return failResult(result);
		if (result.kind === "inconclusive") return fail("INCONCLUSIVE: " + each + ": " + result.reason);
		// A debug task's baseline: a project bench that already fails with a reported mismatch on the unmodified design
		// is recorded, not a stop. It must pass after the repair like every other project bench.
		if (!result.ok && check.baseline && result.kind === "mismatch") { failing.push(each); texts[each] = result.text; queues[each] = result.queue; continue; }
		if (!result.ok && check.contract && result.queue?.verdict.kind === "mismatch") return fail(check.baseline ? result.queue.verdict.text : withOverlap(result.queue.verdict));
		if (!result.ok) return benchAtFault ? undefined : fail((tops.length > 1 ? each + ": " : "") + result.reason);
		const gate = check.contract && !check.baseline ? acceptGate(result.queue, check.contract) : undefined;
		if (gate) return fail(gate);
		if (check.contract && !check.baseline) console.log("independent check (" + each + "): no " + check.contract.requirement.id + " discrepancy in " + check.contract.module + (result.queue.verdict.missing.length ? "; not exercised: " + result.queue.verdict.missing.join(", ") : ""));
		if (limit.record) {
			mkdirSync(path.dirname(limit.record), { recursive: true });
			writeFileSync(limit.record, JSON.stringify({ seconds: result.simSeconds }));
		}
	}
	if (check.baseline) {
		// Worded without failure words: only the exit code carries this step's verdict.
		rmSync(EVIDENCE, { force: true });
		let shown;
		for (const each of failing) {
			// REL3-A6 S1: a recorded failure is reused as the reproduction only when it shows the reported problem by the
			// same rules as a written reproducer, and the request names a signal it must show.
			let judged = !(check.reported ?? []).length && !check.contract ? { kind: "inconclusive", reason: "the request names no port of " + check.target + " for it to show" } : judgeReproduction(texts[each]);
			// REL3-A6 S1 with a queue contract: a failing project bench qualifies, with no port typed, only when the harness's own
			// observations of the contract's instance show a discrepancy for its requirement. A lone failing bench is insufficient.
			if (judged.kind === "shown" && check.contract) {
				const backing = linked(queues[each], check.contract);
				judged = backing ? { ...judged, backing } : { kind: "inconclusive", reason: "the queue contract is not shown: " + notLinked(queues[each], check.contract) };
			}
			console.log("baseline: " + each + " fails on the unmodified design; it must pass after the repair");
if (judged.kind === "shown" && !shown) shown = { top: each, line: judged.line, backing: judged.backing };
			else if (judged.kind !== "shown") console.log("baseline: " + each + " is not reused as the reproduction (" + judged.kind + ": " + soften(judged.reason) + ")");
		}
		if (shown) {
			const digest = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
			const first = shown.line.replace(/^FATAL: .*?:\\d+: /, "");
			mkdirSync(path.dirname(EVIDENCE), { recursive: true });
			const record = JSON.stringify({ source: "baseline", check: "baseline", top: shown.top, benches: Object.fromEntries(check.files.map((file) => [file, digest(file)])), design: Object.fromEntries(design.map((file) => [file, digest(file)])), firstFailure: first, ...(shown.backing ? { contract: { requirement: check.contract.requirement.id, text: shown.backing.text } } : {}) }, null, "\\t") + "\\n";
			writeFileSync(EVIDENCE, record);
			// REL3-A6 R1: the runner keeps this line, with the record's digest, as the route; later steps check the file against it.
			// The digest comes first: the runner keeps at most 200 characters of a line.
			console.log("reuse: " + shown.top + " (record sha256 " + createHash("sha256").update(record).digest("hex") + ") shows the reported problem: " + first.replace(/^FAIL(?:ED|URE)?:?\\s*/i, "").replace(FAILURE, "stop").slice(0, 70));
				if (shown.backing) console.log("reuse: independent check: " + soften(shown.backing.text).slice(0, 170));
				console.log("reuse: no reproducer is written; " + shown.top + " decides acceptance");
			console.log(firstFailureLine(shown.top, shown.line));
		} else if (check.only) {
			return fail("INCONCLUSIVE: the request allows existing evidence only, and no project bench shows the reported problem on the unmodified design" + (failing.length ? " (" + failing.join(", ") + " fails without showing it)" : "") + ". Nothing was edited.");
		}
		console.log("BENCH_AUTO " + name + " PASS (" + tops.filter((t) => !failing.includes(t)).join(", ") + (failing.length ? "; recorded as failing before the repair: " + failing.join(", ") : "") + ")");
		return;
	}
	if (check.control) {
		// Known-bad control: the same bench on the sealed original design must fail, or it does not check the change.
		const original = [...design.map((file) => config.original[file] ?? file).filter(Boolean), ...check.files];
		const control = simulate(original, top, check.seconds);
		if (control.ok) return fail("the bench also passes on the unmodified design, so it does not check the requested change");
		// REL3-C1: only reported failure evidence proves the bench detects the change. A module the task adds may be
		// absent from the original, so its own "Unknown module type" diagnostic is the one accepted build failure.
		const added = (config.added ?? []).map((file) => path.basename(file).replace(/\\.[^.]+$/, ""));
		const unknown = [...control.text.matchAll(/Unknown module type:\\s*([A-Za-z_]\\w*)/g)].map((m) => m[1]);
		const absentOnly = control.kind === "invalid" && /^compilation failed/.test(control.reason) && unknown.length > 0 && unknown.every((m) => added.includes(m));
		if (control.kind !== "mismatch" && !absentOnly) return fail("the control gave no failure evidence on the unmodified design (" + control.kind + ": " + control.reason + "), so the bench is not shown to check the requested change");
		// Worded without failure words: the workflow reads those in a passing check's output as a failure.
		console.log("control: the bench fails on the unmodified design (" + (absentOnly ? "the added module is absent there" : "the bench rejects it") + ")");
	}
	console.log("BENCH_AUTO " + name + " PASS (" + tops.join(", ") + ")");
}
run();
`;
