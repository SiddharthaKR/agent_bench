/** Result labels. A label says what kind of run produced the result, never just that it passed. */
export const RESULT_LABELS = ["repair", "starter_completion", "scripted_control", "assisted", "autonomous", "hardware_tested"] as const;
export type ResultLabel = typeof RESULT_LABELS[number];
/** `failed` is an unsuccessful attempt that was otherwise eligible. `excluded` is an invalid trial (listed, never scored). */
export type RunLabel = ResultLabel | "failed" | "excluded";

export interface RunSummary {
	/** repair: existing project with a defect. starter: prepared project to complete. clean_start: created by the A0 mode. */
	mode: "repair" | "starter" | "clean_start";
	/** True only when the clean-start validator accepted the starting workspace. */
	startValid: boolean;
	termination: string;
	interventions: number;
	/** Files in the final project written by each author. */
	authorship: { model: number; script: number; human: number };
	requiredGates: string[];
	gates: { id: string; passed: boolean; revision?: string }[];
	/** Revision of the delivered sources. */
	finalRevision?: string;
	/** An independent clean rebuild of the delivered package passed the required gates. */
	rebuildVerified: boolean;
	/** Target artifacts produced by this run's build (no stale artifact). */
	artifactsFresh: boolean;
	hardware?: { authorized: boolean; passed: boolean; revision?: string };
}

export interface Classification {
	label: RunLabel;
	reasons: string[];
	/** In the denominator of autonomous solves: a valid scheduled clean-start trial with no scripted authorship. */
	inAutonomousDenominator: boolean;
	autonomousSolve: boolean;
}

/** Required gates, all passed, all on the delivered revision. */
export function gatesOnOneRevision(s: Pick<RunSummary, "requiredGates" | "gates" | "finalRevision">): string[] {
	const problems: string[] = [];
	if (!s.finalRevision) return ["no_final_revision"];
	for (const id of s.requiredGates) {
		const gate = s.gates.find(g => g.id === id);
		if (!gate) problems.push(`gate_missing:${id}`);
		else if (!gate.passed) problems.push(`gate_failed:${id}`);
		else if (gate.revision !== s.finalRevision) problems.push(`gate_stale:${id}`);
	}
	return problems;
}

export function classifyRun(s: RunSummary): Classification {
	const out = (label: RunLabel, reasons: string[], inDen = false, solve = false): Classification => ({ label, reasons, inAutonomousDenominator: inDen, autonomousSolve: solve });
	if (s.mode === "repair") return out("repair", ["repair_mode"]);
	if (s.mode === "starter") return out("starter_completion", ["prepared_starter"]);
	if (!s.startValid || s.termination === "invalid_start") return out("excluded", ["invalid_start"]);
	if (s.termination === "tool_unavailable") return out("excluded", ["tool_unavailable"]);
	if (s.authorship.script > 0) return out("scripted_control", ["script_authored_files"]);
	// From here the trial is a valid scheduled clean-start trial without scripted files.
	const problems = gatesOnOneRevision(s);
	if (!s.rebuildVerified) problems.push("rebuild_not_verified");
	if (!s.artifactsFresh) problems.push("stale_or_missing_artifact");
	if (s.authorship.model === 0) problems.push("no_model_authored_files");
	if (s.authorship.human > 0 || s.interventions > 0) {
		return out(problems.length ? "failed" : "assisted", [s.interventions > 0 ? "interventions" : "human_authored_files", ...problems], true);
	}
	if (problems.length) return out("failed", [s.termination, ...problems], true);
	if (s.hardware?.authorized && s.hardware.passed && s.hardware.revision === s.finalRevision) return out("hardware_tested", ["hardware_evidence"], true, true);
	return out("autonomous", ["clean_start", "zero_interventions", "model_authored", "one_revision", "clean_rebuild"], true, true);
}

export interface Aggregate {
	counts: Record<RunLabel, number>;
	autonomousSolves: number;
	autonomousTrials: number;
	hardwareTested: number;
	excluded: number;
}

/** Only classifications flagged inAutonomousDenominator count. Starter, scripted and repair runs never do. */
export function aggregate(items: Classification[]): Aggregate {
	const counts = Object.fromEntries([...RESULT_LABELS, "failed", "excluded"].map(l => [l, 0])) as Record<RunLabel, number>;
	for (const c of items) counts[c.label]++;
	return {
		counts,
		autonomousSolves: items.filter(c => c.autonomousSolve).length,
		autonomousTrials: items.filter(c => c.inAutonomousDenominator).length,
		hardwareTested: counts.hardware_tested,
		excluded: counts.excluded,
	};
}
