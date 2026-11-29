import type { EvalRunState } from "../src/eval-types.ts";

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
