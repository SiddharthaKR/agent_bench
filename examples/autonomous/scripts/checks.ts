// Validate a generated checker against the evaluator's controls, or install and freeze it in a bootstrapped run.
//   npx tsx examples/autonomous/scripts/checks.ts --run runs/autonomous/led-pattern-001 --evaluator examples/autonomous/led-pattern/evaluator --install [--checker sim_core=<file>]
//   npx tsx examples/autonomous/scripts/checks.ts --run <run folder> --verify
// --install validates every checker (control passes, every wrong variant is rejected), then replaces the placeholder
// commands, records provenance and freezes checks/. `--checker gate=file` supplies a scripted control and labels the run scripted.
// Run the author workflow first: workflow-author.json writes checks/<gate>_tb.sv. The evaluator folder is never copied into the run.
// Exit codes: 0 ok, 2 usage, 3 rejected or blocked or freeze broken.
import { parseArgs } from "node:util";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { installChecks, verifyFreeze } from "../../../src/autonomous/checks.ts";
import { renderValidation } from "../../../src/autonomous/checker-validation.ts";
import type { CleanStartManifest } from "../../../src/autonomous/clean-start.ts";

const { values } = parseArgs({ options: { run: { type: "string" }, evaluator: { type: "string" }, install: { type: "boolean" }, verify: { type: "boolean" }, checker: { type: "string", multiple: true } } });
if (!values.run || [values.install, values.verify].filter(Boolean).length !== 1 || (values.install && !values.evaluator)) {
	console.error("Usage: checks.ts --run <run folder> (--install --evaluator <folder> [--checker gate=file ...] | --verify)");
	process.exit(2);
}
const runDir = path.resolve(values.run);
if (values.install) {
	const checkerFiles = Object.fromEntries((values.checker ?? []).map(c => { const i = c.indexOf("="); return [c.slice(0, i), c.slice(i + 1)]; }));
	const r = await installChecks({ runDir, evaluatorDir: path.resolve(values.evaluator!), checkerFiles });
	for (const report of r.reports) console.log(renderValidation(report));
	if (r.status !== "frozen") { console.log(`${r.status.toUpperCase()}: ${r.status === "rejected" ? "the checker did not validate." : r.message}`); for (const v of r.violations) console.log(`  ${v.kind} ${v.path}: ${v.detail}`); process.exit(3); }
	console.log("Frozen. Replaced commands:");
	for (const x of r.replaced) console.log(`  ${x.gate}: ${x.from} -> ${x.to}`);
	console.log(`Command: ${r.command}`);
} else {
	const manifest = JSON.parse(await readFile(path.join(runDir, "manifest.json"), "utf8")) as CleanStartManifest;
	const s = await verifyFreeze(path.join(runDir, "workspace"), manifest);
	console.log(s.frozen ? `Freeze intact (${manifest.scaffold!.checks!.files.length} files, hash ${manifest.scaffold!.checks!.hash.slice(0, 12)}).` : `FREEZE BROKEN:\n${s.problems.map(p => `  ${p}`).join("\n")}`);
	if (!s.frozen) process.exit(3);
}
