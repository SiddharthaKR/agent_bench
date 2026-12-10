// One supported end-to-end command: written specification to packaged bitstream and an independent clean rebuild.
//   Scripted control (no model; label scripted_control, never autonomous):
//     npx tsx examples/autonomous/scripts/run.ts --benchmark led-pattern --out runs/autonomous/led-pattern-delivery-001 --scripted-control
//   Model-driven (needs a configured server; not run during A6 validation):
//     npx tsx examples/autonomous/scripts/run.ts --benchmark led-pattern --out runs/autonomous/led-pattern-model-001 --server <name> [--plan <file>]
//   Check an existing package:
//     npx tsx examples/autonomous/scripts/run.ts --verify-package runs/autonomous/<run>/package
// Stages: create_run, requirements, plan, bootstrap, author_checks, install_checks, install_build, generate_rtl, gates, package, rebuild, classify.
// Scripted inputs: --plan <file>, --checker gate=<file> (repeatable), --rtl-from <dir|map.json>, --xdc <file>, or --scripted-control for the
// evaluator's scripted-control.json. Any scripted input labels the run scripted. Vivado runs append VIVADO_START/VIVADO_END lines to --vivado-log.
// Exit codes: 0 delivered and rebuilt, 2 usage, 3 stopped at a failing stage (delivery-result.json names it and the last safe checkpoint).
import { parseArgs } from "node:util";
import path from "node:path";
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { deliver, type ScriptedInputs } from "../../../src/autonomous/deliver.ts";
import { renderPackageListing, verifyPackage } from "../../../src/autonomous/package.ts";

const { values } = parseArgs({ options: {
	benchmark: { type: "string" }, out: { type: "string" }, "scripted-control": { type: "boolean" }, plan: { type: "string" }, checker: { type: "string", multiple: true },
	"rtl-from": { type: "string" }, xdc: { type: "string" }, server: { type: "string" }, model: { type: "string" }, "config-local": { type: "string" },
	"vivado-log": { type: "string" }, "verify-package": { type: "string" },
} });
const root = path.resolve(import.meta.dirname, "../../..");

if (values["verify-package"]) {
	const r = await verifyPackage(path.resolve(values["verify-package"]));
	if (r.manifest) console.log(renderPackageListing(r.manifest));
	for (const p of r.problems) console.log(`REJECTED ${p.code}${p.path ? " " + p.path : ""}: ${p.detail}`);
	console.log(r.problems.length ? "Package is not valid." : "Package is complete and every hash matches.");
	process.exit(r.problems.length ? 3 : 0);
}
if (!values.benchmark || !values.out || !/^[a-z0-9-]+$/.test(values.benchmark)) {
	console.error("Usage: run.ts --benchmark <id> --out <new run folder> (--scripted-control | --server <name> | scripted inputs...) [--vivado-log <file>]\n       run.ts --verify-package <package folder>");
	process.exit(2);
}
const benchmarkDir = path.join(root, "examples/autonomous", values.benchmark);
const evaluatorDir = path.join(benchmarkDir, "evaluator");
const scripted: ScriptedInputs = {};
if (values["scripted-control"]) {
	const file = path.join(evaluatorDir, "scripted-control.json");
	const map = JSON.parse(await readFile(file, "utf8")) as { plan: string; checkers: Record<string, string>; files: unknown[] };
	scripted.plan = path.resolve(path.dirname(file), map.plan);
	scripted.checkers = Object.fromEntries(Object.entries(map.checkers).map(([g, f]) => [g, path.resolve(evaluatorDir, f)]));
	scripted.rtlFrom = file;
}
if (values.plan) scripted.plan = path.resolve(values.plan);
if (values.checker?.length) scripted.checkers = { ...scripted.checkers, ...Object.fromEntries(values.checker.map(c => { const i = c.indexOf("="); return [c.slice(0, i), path.resolve(c.slice(i + 1))]; })) };
if (values["rtl-from"]) scripted.rtlFrom = path.resolve(values["rtl-from"]);
if (values.xdc) scripted.xdc = path.resolve(values.xdc);

let hooks;
if (values.server) {
	const { createModelHooks } = await import("../../../src/autonomous/agent-hooks.ts");
	hooks = createModelHooks({ root, server: values.server, model: values.model, configLocalPath: values["config-local"] });
	console.log(`Model path: server ${values.server}. Stages without a scripted input call the model workflows.`);
} else if (!values["scripted-control"] && !scripted.rtlFrom) console.log("No --server and no scripted RTL: the run will stop at the first stage that needs an author.");

const vivadoLog = path.resolve(values["vivado-log"] ?? path.join(root, "runs/autonomous/vivado-windows.log"));
mkdirSync(path.dirname(vivadoLog), { recursive: true });
if (!existsSync(vivadoLog)) appendFileSync(vivadoLog, "");
const runDir = path.resolve(values.out);
console.log(`Run ${runDir}${Object.keys(scripted).length ? `\nScripted inputs: ${Object.keys(scripted).join(", ")} (run is labelled scripted_control)` : ""}`);
const result = await deliver({ benchmarkDir, evaluatorDir, runDir, scripted, hooks, vivadoLog, log: l => console.log(l) });
console.log(`\nTermination: ${result.termination}; elapsed ${result.elapsedSec} s; within budget: ${result.withinBudget}`);
if (result.firstFailingStage) console.log(`First failing stage: ${result.firstFailingStage}. Last safe checkpoint: ${result.lastSafeCheckpoint ? `${result.lastSafeCheckpoint.stage} (revision ${result.lastSafeCheckpoint.revision?.slice(0, 12)})` : "none"}.`);
if (result.label) console.log(`Label: ${result.label.label} (${result.label.reasons.join(", ")}); autonomous denominator: ${result.label.inAutonomousDenominator}`);
if (result.rebuild) {
	const b = result.rebuild.bitstream;
	console.log(`Rebuild verified: ${result.rebuild.rebuildVerified}. Bitstreams ${b.identical ? "identical" : "differ"}: original ${b.original?.sha256} rebuilt ${b.rebuilt?.sha256}\n  ${b.explanation}`);
	console.log(`WNS/WHS original ${result.rebuild.timing.original.wns}/${result.rebuild.timing.original.whs} ns, rebuilt ${result.rebuild.timing.rebuilt.wns}/${result.rebuild.timing.rebuilt.whs} ns`);
}
console.log(`Result: ${path.join(runDir, "delivery-result.json")}`);
process.exit(result.firstFailingStage ? 3 : 0);
