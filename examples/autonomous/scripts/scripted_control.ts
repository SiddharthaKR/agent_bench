// SCRIPTED CONTROL: prove the A2-A5 pipeline end to end with evaluator-supplied RTL. Never an autonomous solve.
//   npx tsx examples/autonomous/scripts/scripted_control.ts --out runs/autonomous/led-pattern-scripted-control-001
// Creates a clean-start run, bootstraps it from the fixture plan (scripted), freezes the checks (scripted reference bench, harness fact checks),
// installs the A5 build gates (harness-generated XDC), writes the evaluator control RTL (scripted) and runs every gate through the frozen
// drivers, including a real Vivado batch build. The run is classified with classifyRun and can only come out as scripted_control.
// Exit codes: 0 all gates passed, 2 usage, 3 a gate failed or the tool is unavailable.
import { parseArgs } from "node:util";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createRun } from "../../../src/autonomous/create-run.ts";
import { bootstrapRun } from "../../../src/autonomous/bootstrap.ts";
import { installChecks, verifyFreeze } from "../../../src/autonomous/checks.ts";
import { installBuild } from "../../../src/autonomous/build.ts";
import { sha256, validateScaffolded, workspaceRevision, type CleanStartManifest } from "../../../src/autonomous/clean-start.ts";
import { classifyRun, type RunSummary } from "../../../src/autonomous/labels.ts";

const { values } = parseArgs({ options: { out: { type: "string" } } });
if (!values.out) { console.error("Usage: scripted_control.ts --out <new run folder>"); process.exit(2); }
const root = path.resolve(import.meta.dirname, "../../..");
const benchmarkDir = path.join(root, "examples/autonomous/led-pattern");
const evaluatorDir = path.join(benchmarkDir, "evaluator");
const runDir = path.resolve(values.out);
const ws = path.join(runDir, "workspace");
const started = Date.now();

const run = await createRun({ benchmarkDir, outDir: runDir });
if (!run.valid) { console.error("invalid start", run.violations); process.exit(3); }
const boot = await bootstrapRun({ runDir, planFile: path.join(root, "test/fixtures/autonomous/led-pattern-plan.json") });
if (boot.status !== "bootstrapped") { console.error(boot.message); process.exit(3); }
const checks = await installChecks({ runDir, evaluatorDir, checkerFiles: { sim_core: path.join(evaluatorDir, "reference-checker/sim_core_tb.sv") } });
if (checks.status !== "frozen") { console.error(checks.message); process.exit(3); }
const build = await installBuild({ runDir });
if (build.status !== "installed") { console.error(build.message, build.problems); process.exit(3); }
console.log(`Run ${runDir}\nInstalled: checks frozen (${checks.replaced.map(r => r.gate).join(", ")}), build gates (${build.replaced.map(r => r.gate).join(", ")}).`);

// Scripted RTL: evaluator control files, labelled scripted in the result.
const rtl: [string, string][] = [["control/led_pattern.sv", "rtl/led_pattern.sv"], ["top-control/reset_sync.sv", "rtl/reset_sync.sv"], ["top-control/kcu116_led_pattern.sv", "rtl/kcu116_led_pattern.sv"], ["top-control/ibufds_model.sv", "sim/ibufds_model.sv"]];
for (const [from, to] of rtl) { await mkdir(path.dirname(path.join(ws, to)), { recursive: true }); await copyFile(path.join(evaluatorDir, from), path.join(ws, to)); }

const order = ["compile", "sim_core", "divider_rate", "reset_synchronizer", "synth", "impl", "timing", "bitstream"];
const project = JSON.parse(await readFile(path.join(ws, "project.json"), "utf8")) as { commands: Record<string, { run: string }> };
const results: { gate: string; passed: boolean; seconds: number; output: string }[] = [];
for (const gate of order) {
	const [node, ...args] = project.commands[gate]!.run.split(/\s+/);
	const t = Date.now();
	const r = spawnSync(node === "node" ? process.execPath : node!, args, { cwd: ws, encoding: "utf8", maxBuffer: 16 << 20 });
	const output = `${r.stdout ?? ""}${r.stderr ?? ""}`;
	results.push({ gate, passed: r.status === 0, seconds: Math.round((Date.now() - t) / 1000), output });
	console.log(`${r.status === 0 ? "PASS" : "FAIL"} ${gate} (${results.at(-1)!.seconds} s)\n${output.trim().split("\n").map(l => "    " + l).join("\n")}`);
	if (r.status !== 0) break;
}

const manifest = JSON.parse(await readFile(path.join(runDir, "manifest.json"), "utf8")) as CleanStartManifest;
const freeze = await verifyFreeze(ws, manifest);
const revision = await workspaceRevision(ws);
const authors = (await validateScaffolded(ws, manifest)).authorship;
const bitPath = await (async () => { const l = path.join(ws, ".build/latest.json"); return existsSync(l) ? JSON.parse(await readFile(l, "utf8")).id as string : undefined; })();
const bitFile = bitPath ? path.join(ws, ".build", bitPath, "kcu116_led_pattern.bit") : undefined;
const summary: RunSummary = {
	mode: "clean_start", startValid: true, termination: results.every(r => r.passed) && results.length === order.length ? "completed" : "failed_gate", interventions: 0,
	authorship: { model: 0, script: authors.script + rtl.length, human: 0 }, requiredGates: manifest.requiredGates,
	gates: results.map(r => ({ id: r.gate, passed: r.passed, revision })), finalRevision: revision, rebuildVerified: false, artifactsFresh: !!bitFile && existsSync(bitFile),
};
const label = classifyRun(summary);
const bitHash = bitFile && existsSync(bitFile) ? sha256(await readFile(bitFile)) : undefined;
const buildSummary = bitPath ? JSON.parse(await readFile(path.join(ws, ".build", bitPath, "summary.json"), "utf8")) : undefined;
const out = { schema: 1, kind: "scripted_control", note: "Evaluator control RTL run through the real pipeline. Not an autonomous solve.", label, freezeIntact: freeze.frozen, freezeProblems: freeze.problems, revision, bitstream: bitFile && { path: bitFile, sha256: bitHash }, build: buildSummary, elapsedSec: Math.round((Date.now() - started) / 1000), gates: results.map(r => ({ gate: r.gate, passed: r.passed, seconds: r.seconds, output: r.output.split("\n").filter(Boolean).slice(0, 12) })) };
await writeFile(path.join(runDir, "scripted-control-result.json"), JSON.stringify(out, null, "\t") + "\n");
console.log(`\nLabel: ${label.label} (${label.reasons.join(", ")}); autonomous denominator: ${label.inAutonomousDenominator}; freeze intact: ${freeze.frozen}`);
console.log(`Bitstream: ${bitFile} sha256 ${bitHash}\nElapsed: ${out.elapsedSec} s\nResult: ${path.join(runDir, "scripted-control-result.json")}`);
process.exit(summary.termination === "completed" ? 0 : 3);
