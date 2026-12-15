// A6.1 grading hook. Both arms are graded by this one function, after deliver() has run the shared A5/A6 tail
// (gates, package, clean rebuild). It adds only the independent re-checks that already exist: verifyPackage,
// verifyRunEvidence, the evaluator-leak scan and the label. It never creates a judge and never copies evaluator files anywhere.
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { findEvaluatorLeaks } from "../../src/autonomous/clean-start.ts";
import type { DeliveryResult } from "../../src/autonomous/deliver.ts";
import { verifyPackage, verifyRunEvidence } from "../../src/autonomous/package.ts";

export interface Grade {
	verified: boolean;
	/** Why not, empty when verified. */
	reasons: string[];
	label: string | null;
	autonomousCounts: boolean;
	functionalPass: boolean;
	timingClean: boolean;
	rebuildVerified: boolean;
}

/** scriptedControl: the control is evaluator material by design, so the leak scan is skipped; its label is the guard. */
export async function gradeTrial(runDir: string, evaluatorDir: string, options: { scriptedControl?: boolean } = {}): Promise<Grade> {
	const reasons: string[] = [];
	const file = join(runDir, "delivery-result.json");
	if (!existsSync(file)) return { verified: false, reasons: ["no delivery-result.json"], label: null, autonomousCounts: false, functionalPass: false, timingClean: false, rebuildVerified: false };
	const result = JSON.parse(await readFile(file, "utf8")) as DeliveryResult;
	const passed = (g: string) => result.gates.some(x => x.gate === g && x.passed);
	const functionalPass = passed("compile") && passed("sim_core");
	const timingClean = passed("impl") && passed("timing") && passed("bitstream");
	const rebuildVerified = !!result.rebuild?.rebuildVerified;
	if (result.firstFailingStage) reasons.push(`first failing stage ${result.firstFailingStage}`);
	if (!functionalPass) reasons.push("functional gates did not pass");
	if (!timingClean) reasons.push("implementation, timing or bitstream gate did not pass");
	if (!rebuildVerified) reasons.push("clean rebuild not verified");
	if (result.withinBudget === false) reasons.push("over wall budget");
	if (result.package) {
		const pkg = await verifyPackage(result.package.dir);
		for (const p of pkg.problems) reasons.push(`package ${p.code}${p.path ? " " + p.path : ""}`);
	} else reasons.push("no package");
	if (existsSync(join(runDir, "manifest.json"))) {
		try {
			const ev = await verifyRunEvidence(runDir, { evaluatorDir });
			for (const p of ev.problems) if (!(options.scriptedControl && p.code === "evaluator_leak")) reasons.push(`evidence ${p.code}${p.gate ? ":" + p.gate : ""}`);
		} catch (e) { reasons.push(`evidence unreadable: ${(e as Error).message.slice(0, 80)}`); }
		for (const v of options.scriptedControl ? [] : await findEvaluatorLeaks(join(runDir, "workspace"), evaluatorDir)) reasons.push(`evaluator_leak ${v.path}`);
	}
	return { verified: reasons.length === 0, reasons, label: result.label?.label ?? null, autonomousCounts: !!result.label?.inAutonomousDenominator && reasons.length === 0, functionalPass, timingClean, rebuildVerified };
}
