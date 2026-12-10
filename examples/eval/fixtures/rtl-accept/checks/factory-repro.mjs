import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const files = readdirSync("rtl", { withFileTypes: true })
	.filter(entry => entry.isFile() && /^[a-z0-9_]+\.sv$/i.test(entry.name));
if (files.length !== 1) throw new Error("Expected exactly one standalone RTL file.");
const name = files[0].name;
const source = path.resolve("rtl", name);
const bench = path.resolve("checks", name);
const text = readFileSync(source, "utf8").replace(/^\s*`timescale[ \t]+\d+(?:fs|ps|ns|us|ms|s)[ \t]*\/[ \t]*\d+(?:fs|ps|ns|us|ms|s)[ \t]*$/gm, "");
if (/[`\\]|\b(?:import|export|program|bind|force|release)\b/.test(text)) {
	throw new Error("Expected standalone RTL without directives or external bindings.");
}
const allowed = new Set(["$clog2", "$signed", "$unsigned", "$bits"]);
for (const [call] of text.matchAll(/\$[\w$]+/g)) {
	if (!allowed.has(call)) throw new Error("Unsupported RTL system function: " + call);
}

const folder = mkdtempSync(path.join(tmpdir(), "factory-rtl-repro-"));
function run(tool, args) {
	const result = spawnSync(tool, args, { cwd: folder, encoding: "utf8", timeout: 15000 });
	if (result.error) throw result.error;
	process.stdout.write(result.stdout);
	process.stderr.write(result.stderr);
	if (result.status !== 0) throw new Error(tool + " exited with " + result.status);
	return result.stdout;
}
try {
	run("iverilog", ["-g2012", "-s", "public_repro", "-o", "sim.vvp", source, bench]);
	const output = run("vvp", ["sim.vvp"]);
	if (!output.split(/\r?\n/).includes("PASS")) throw new Error("Missing public reproducer PASS marker.");
} finally {
	rmSync(folder, { recursive: true, force: true });
}
