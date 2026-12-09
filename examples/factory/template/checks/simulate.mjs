// Generic Icarus driver. Compiles every bench in checks/*_tb.sv against the HDL below.
// Fails on a nonzero exit, or on any output line containing FAIL, $fatal or ERROR.
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync } from "node:fs";
import path from "node:path";

const sourceDirs = ["rtl", "board"]; // all *.sv files in these folders
const benchDir = "checks";           // benches are *_tb.sv; module name = file name

const list = dir => readdirSync(dir).filter(f => f.endsWith(".sv")).sort().map(f => `${dir}/${f}`);
const sources = sourceDirs.flatMap(list);
const benches = list(benchDir).filter(f => f.endsWith("_tb.sv"));
if (!benches.length) { console.log("ERROR: no checks/*_tb.sv bench found"); process.exit(1); }

const build = path.resolve("runs/simulation");
mkdirSync(build, { recursive: true });
const iverilog = process.env.FACTORY_IVERILOG ?? "iverilog";
const vvp = process.env.FACTORY_VVP ?? "vvp";

function run(command, args) {
	const r = spawnSync(command, args, { encoding: "utf8", timeout: 20_000 });
	if (r.error) throw r.error;
	return { ok: r.status === 0, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

for (const bench of benches) {
	const top = path.basename(bench, ".sv");
	const image = path.join(build, top + ".vvp");
	const compile = run(iverilog, ["-g2012", "-s", top, "-o", image, ...sources, bench]);
	if (!compile.ok) { process.stdout.write(compile.out); process.exit(1); }
	const sim = run(vvp, [image]);
	const lines = sim.out.split(/\r?\n/);
	const bad = lines.filter(l => /FAIL|\$fatal|ERROR/.test(l));
	// Print the first failure first so the router sees it.
	process.stdout.write([...bad, ...lines.filter(l => !bad.includes(l))].join("\n"));
	if (!sim.ok || bad.length) process.exit(1);
}
