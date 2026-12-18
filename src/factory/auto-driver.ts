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
function run() {
	if (!check) return fail("unknown check " + name);
	const files = [...config.design, ...check.files];
	const missing = files.filter((file) => !existsSync(file));
	if (missing.length) return fail("missing input " + missing.join(", "));
	let top = check.top;
	if (!top) top = /^\\s*module\\s+([A-Za-z_]\\w*)/m.exec(readFileSync(check.files[0], "utf8"))?.[1];
	if (!top) return fail("no module found in " + check.files[0]);
	const dir = mkdtempSync(path.join(tmpdir(), "bench-auto-"));
	try {
		const image = path.join(dir, "sim.vvp");
		const include = config.include.flatMap((folder) => ["-I", path.resolve(folder)]);
		const compile = spawnSync("iverilog", ["-g2012", "-s", top, "-o", image, ...include, ...files.map((file) => path.resolve(file))], { encoding: "utf8", timeout: 120000 });
		show(compile);
		if (compile.error) return fail("could not run iverilog: " + compile.error.message);
		if (compile.status !== 0) return fail("compilation failed for " + top);
		const sim = spawnSync("vvp", ["-n", image], { cwd: dir, encoding: "utf8", timeout: check.seconds * 1000 });
		const text = show(sim);
		if (sim.error) return fail("simulation did not finish: " + sim.error.message);
		if (sim.status !== 0) return fail("simulation exited with " + sim.status);
		if (/\\b(?:FAIL(?:ED|URE)?|ERROR|FATAL|MISMATCH)\\b/i.test(text)) return fail("the bench reported a failure");
		if (!/\\bPASS(?:ED)?\\b/.test(text)) return fail("no success marker; a silent simulation is not evidence");
		console.log("BENCH_AUTO " + name + " PASS (" + top + ")");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
run();
`;
