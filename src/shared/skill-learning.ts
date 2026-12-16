interface LearningCheck {
	tool?: string;
	target?: string;
	passed: boolean;
	error?: string;
	incomplete?: boolean;
	ranBeforeLastEdit?: boolean;
}

/** A recovery must finish with fresh, conclusive success for the same check. */
export function hasRecoveredCheck(checks: readonly LearningCheck[]): boolean {
	const key = (check: LearningCheck) => `${check.tool ?? ""}\0${check.target ?? ""}`;
	const latest = new Map<string, LearningCheck>();
	for (const check of checks) latest.set(key(check), check);
	const fresh = [...latest.values()].filter(check => !check.ranBeforeLastEdit);
	if (!fresh.length || fresh.some(check => !check.passed || check.incomplete)) return false;
	return fresh.some(check => {
		const index = checks.lastIndexOf(check);
		return checks.slice(0, index).some(earlier => key(earlier) === key(check) && !earlier.passed && !earlier.incomplete);
	});
}

/** Share the authoritative workflow gate between the rendered action and the API. */
export function canProposeSkill(workflow: {
	checks: readonly LearningCheck[];
	verification?: string;
	verdict?: { state: string };
}): boolean {
	return (workflow.verdict?.state ?? workflow.verification) === "passed" && hasRecoveredCheck(workflow.checks);
}
