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
export const AUTO_INTEGRATE_TCL = "checks/bench-auto-integrate.tcl";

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
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const name = process.argv[2];
const config = JSON.parse(readFileSync(${JSON.stringify(AUTO_CONFIG_PATH)}, "utf8"));
const check = Object.hasOwn(config.checks, name) ? config.checks[name] : undefined;
function fail(message) {
	console.log("FAIL: " + message);
	process.exitCode = 1;
}
function show(result) {
	const text = (result.stdout ?? "") + (result.stderr ?? "");
	if (text) process.stdout.write(text.endsWith("\\n") ? text : text + "\\n");
	return text;
}
function simulate(files, top, seconds) {
	const dir = mkdtempSync(path.join(tmpdir(), "bench-auto-"));
	try {
		const image = path.join(dir, "sim.vvp");
		const include = config.include.flatMap((folder) => ["-I", path.resolve(folder)]);
		const compile = spawnSync("iverilog", ["-g2012", "-s", top, "-o", image, ...include, ...files.map((file) => path.resolve(file))], { encoding: "utf8", timeout: 120000 });
		const compiled = (compile.stdout ?? "") + (compile.stderr ?? "");
		// REL3-C1: every result has a kind. Only "mismatch" is functional evidence against the design; "invalid" and
		// "unavailable" say nothing about its behavior, and only "pass" is a pass.
		if (compile.error) return { ok: false, kind: "unavailable", text: compiled, reason: "could not run iverilog: " + compile.error.message };
		if (compile.status !== 0) return { ok: false, kind: "invalid", text: compiled, reason: "compilation failed for " + top };
		const sim = spawnSync("vvp", ["-n", image], { cwd: dir, encoding: "utf8", timeout: seconds * 1000 });
		// The verdict reads the simulator's own output, never compiler messages.
		const output = (sim.stdout ?? "") + (sim.stderr ?? "");
		const text = compiled + output;
		if (sim.error) return { ok: false, kind: "unavailable", text, reason: "simulation did not finish: " + sim.error.message };
		// Failure evidence wins over any success line.
		if (/\\b(?:FAIL(?:ED|URE)?|ERROR|FATAL|MISMATCH)\\b/i.test(output)) return { ok: false, kind: "mismatch", text, reason: "the bench reported a failure" };
		if (sim.status !== 0) return { ok: false, kind: "invalid", text, reason: "simulation exited with " + sim.status + " without reporting a failure" };
		// Success is a whole marker line: PASS or PASSED (optionally after ALL or TESTS), then end of line or punctuation.
		// "NOT PASS", "pass count 0" and "PASSED 0 of 4" never count.
		if (!/^\\s*(?:ALL\\s+)?(?:TESTS?\\s+)?PASS(?:ED)?(?=\\s*(?:$|[:.!(,-]))/im.test(output)) return { ok: false, kind: "invalid", text, reason: "no success marker; a silent simulation is not evidence" };
		return { ok: true, kind: "pass", text };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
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
function run() {
	if (!check) return fail("unknown check " + name);
	if (check.integration) return integrate(check.integration);
	// A file the task adds does not exist before the implementer writes it, so the baseline runs without it.
	const design = config.design.filter((file) => existsSync(file) || !(config.added ?? []).includes(file));
	const files = [...design, ...check.files];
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
		const shown = simulate(original, top, check.seconds);
		show({ stdout: shown.text });
		if (shown.ok) return fail("the reproducer passes on the unmodified design, so the reported problem is not shown. No RTL was changed.");
		if (shown.kind !== "mismatch") return fail("the reproducer could not show the reported problem (" + shown.kind + ": " + shown.reason + "). No RTL was changed.");
		console.log("reproduced: the bench fails on the unmodified design (" + shown.reason + ")");
		return;
	}
	const result = simulate(files, top, check.seconds);
	show({ stdout: result.text });
	if (!result.ok) return fail(result.reason);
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
	console.log("BENCH_AUTO " + name + " PASS (" + top + ")");
}
run();
`;
