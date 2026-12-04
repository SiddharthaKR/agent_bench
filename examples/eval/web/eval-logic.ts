import type { EvalProblemState, EvalRunState, EvalVariant } from "../src/eval-types.ts";

export function pairedResults(problems: readonly EvalProblemState[], judgeId: string, comparison?: EvalRunState["comparison"]) {
	const pairs = new Map<string, { label: string; baseline?: EvalProblemState; candidate?: EvalProblemState }>();
	for (const item of problems) {
		if (!item.variant) continue;
		const key = JSON.stringify([item.problem, item.attempt]);
		const pair = pairs.get(key) ?? { label: item.key.slice(0, item.key.lastIndexOf(" · ")) };
		pair[item.variant] = item;
		pairs.set(key, pair);
	}
	const verdict = (item?: EvalProblemState) => item?.status === "done" ? item.verdicts[judgeId] : undefined;
	const complete = (value?: string) => !!value && !["JUDGE_ERROR", "TIME", "TIMEOUT"].includes(value);
	return [...pairs.values()].map((pair) => {
		const a = verdict(pair.baseline);
		const b = verdict(pair.candidate);
		const mcpUnavailable = comparison?.kind === "mcp" && !pair.candidate?.evidence?.some(({ stepId, context }) =>
			stepId === comparison.stepId && context.mcp?.some((server) => server.name === comparison.label && server.status !== "unavailable"));
		const change = !complete(a) || !complete(b) || mcpUnavailable ? "Incomplete"
			: a === "PASS" && b !== "PASS" ? "Regressed"
			: a !== "PASS" && b === "PASS" ? "Improved"
			: a === "PASS" ? "Both passed" : "Both failed";
		return { ...pair, change };
	});
}

export const variantLabels: Record<EvalVariant, string> = { baseline: "Baseline", candidate: "With change" };

export function evaluationSample(problems: { dev: string[]; heldout: string[] }, count: number): string[] {
	const all = [...new Set([...problems.dev, ...problems.heldout])].sort();
	return all.slice(0, Math.max(1, Math.min(all.length, Math.floor(count) || 1)));
}

/** Problems a VerilogEval run covers for a choice in the picker. */
export function pickProblems(problems: { dev: string[]; heldout: string[] }, choice: "dev" | "heldout" | "all" | "pick", ticked: readonly string[]): string[] {
	if (choice === "dev") return [...problems.dev];
	if (choice === "heldout") return [...problems.heldout];
	const all = [...problems.dev, ...problems.heldout].sort();
	return choice === "all" ? all : all.filter((name) => ticked.includes(name));
}

/** Passes and judged problems per judge step. */
export function evalTotals(state: EvalRunState): { id: string; name: string; pass: number; judged: number }[] {
	return state.judges.map((judge) => {
		const verdicts = state.problems.map((item) => item.verdicts[judge.id]).filter((verdict): verdict is string => !!verdict);
		return { ...judge, pass: verdicts.filter((verdict) => verdict === "PASS").length, judged: verdicts.length };
	});
}
