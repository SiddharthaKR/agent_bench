// Validate a design plan, bootstrap the project from it, or report what a changed specification invalidates.
//   npx tsx examples/autonomous/scripts/plan.ts --run runs/autonomous/led-pattern-001 --check [--plan <file>]
//   npx tsx examples/autonomous/scripts/plan.ts --run <run folder> --bootstrap [--plan <file>]
//   npx tsx examples/autonomous/scripts/plan.ts --run <run folder> --status
// The plan is read from <run>/workspace/design/plan.json (written by the model). `--plan <file>` supplies one from elsewhere
// and labels the run scripted. Exit codes: 0 ok, 2 usage, 3 plan rejected or blocked.
import { parseArgs } from "node:util";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { analyzeRun } from "../../../src/autonomous/analyze.ts";
import { bootstrapRun } from "../../../src/autonomous/bootstrap.ts";
import { renderValidation, validatePlan, validatePlanShape, type DesignPlan } from "../../../src/autonomous/plan.ts";
import { invalidate, readPlanState, renderInvalidation } from "../../../src/autonomous/plan-state.ts";

const { values } = parseArgs({ options: { run: { type: "string" }, plan: { type: "string" }, check: { type: "boolean" }, bootstrap: { type: "boolean" }, status: { type: "boolean" } } });
if (!values.run || [values.check, values.bootstrap, values.status].filter(Boolean).length !== 1) {
	console.error("Usage: plan.ts --run <run folder> (--check | --bootstrap | --status) [--plan <file>]");
	process.exit(2);
}
const runDir = path.resolve(values.run);
if (values.bootstrap) {
	const r = await bootstrapRun({ runDir, planFile: values.plan });
	if (r.status === "blocked") {
		console.log(`BLOCKED: ${r.message}`);
		for (const i of r.issues) console.log(`  ${i.code} [${i.path}] ${i.message}`);
		for (const v of r.violations) console.log(`  ${v.kind} ${v.path}: ${v.detail}`);
		process.exit(3);
	}
	console.log("Bootstrapped. Scaffold files:");
	for (const f of r.files) console.log(`  ${f.provenance.padEnd(8)} ${f.role.padEnd(8)} ${f.path}`);
	console.log("Placeholders (fail until the named phase supplies the check): " + r.placeholders.map(p => `${p.name}(${p.phase})`).join(", "));
	console.log(`Command: ${r.command}`);
} else if (values.check) {
	const file = values.plan ? path.resolve(values.plan) : path.join(runDir, "workspace/design/plan.json");
	const plan = JSON.parse(await readFile(file, "utf8")) as DesignPlan;
	const analysis = await analyzeRun(runDir);
	const shape = validatePlanShape(plan);
	const result = shape.length || !analysis.parsed ? { ok: false, errors: shape, warnings: [] } : validatePlan(plan, { parsed: analysis.parsed, status: analysis.status });
	console.log(renderValidation(result));
	if (!result.ok) process.exit(3);
} else {
	const state = await readPlanState(runDir);
	if (!state) { console.log("No plan state: the run has not been bootstrapped."); process.exit(3); }
	const analysis = await analyzeRun(runDir);
	const report = invalidate(state.plan, analysis.parsed ? { requirements: analysis.parsed } : {}, state.evidence);
	console.log(`Plan ${state.planHash.slice(0, 12)} for requirements ${state.requirementsHash.slice(0, 12)}; current requirements ${analysis.parsed?.requirementsHash.slice(0, 12) ?? "unavailable"}`);
	console.log(renderInvalidation(report));
	console.log("Evidence: " + (state.evidence.map(e => `${e.id}=${e.status}`).join(", ") || "none"));
}
