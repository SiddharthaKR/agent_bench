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

export const AUTO_DRIVER_SOURCE = `import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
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
		if (compile.error) return { ok: false, text: compiled, reason: "could not run iverilog: " + compile.error.message };
		if (compile.status !== 0) return { ok: false, text: compiled, reason: "compilation failed for " + top };
		const sim = spawnSync("vvp", ["-n", image], { cwd: dir, encoding: "utf8", timeout: seconds * 1000 });
		const text = compiled + (sim.stdout ?? "") + (sim.stderr ?? "");
		if (sim.error) return { ok: false, text, reason: "simulation did not finish: " + sim.error.message };
		if (sim.status !== 0) return { ok: false, text, reason: "simulation exited with " + sim.status };
		if (/\\b(?:FAIL(?:ED|URE)?|ERROR|FATAL|MISMATCH)\\b/i.test(text)) return { ok: false, text, reason: "the bench reported a failure" };
		// Success is a line that starts with the marker, so "NOT PASS" or "pass count 0" never counts.
		if (!/^\\s*(?:(?:ALL\\s+)?TESTS?\\s+)?PASS(?:ED)?\\b/im.test(text)) return { ok: false, text, reason: "no success marker; a silent simulation is not evidence" };
		return { ok: true, text };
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
function run() {
	if (!check) return fail("unknown check " + name);
	const files = [...config.design, ...check.files];
	const missing = files.filter((file) => !existsSync(file));
	if (missing.length) return fail("missing input " + missing.join(", "));
	let top = check.top;
	if (!top) top = /^\\s*module\\s+([A-Za-z_]\\w*)/m.exec(readFileSync(check.files[0], "utf8"))?.[1];
	if (!top) return fail("no module found in " + check.files[0]);
	if (check.modules) return elaborate(files, top, check.modules);
	const result = simulate(files, top, check.seconds);
	show({ stdout: result.text });
	if (!result.ok) return fail(result.reason);
	if (check.control) {
		// Known-bad control: the same bench on the sealed original design must fail, or it does not check the change.
		const original = [...config.design.map((file) => config.original[file] ?? file).filter(Boolean), ...check.files];
		const control = simulate(original, top, check.seconds);
		if (control.ok) return fail("the bench also passes on the unmodified design, so it does not check the requested change");
		console.log("control: the bench fails on the unmodified design (" + control.reason + ")");
	}
	console.log("BENCH_AUTO " + name + " PASS (" + top + ")");
}
run();
`;
