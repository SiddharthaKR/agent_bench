import type { Workflow } from "../../../src/shared/api.ts";
import type { EvalComparison, EvalVariant } from "./eval-types.ts";

export function comparisonWorkflow(workflow: Workflow, comparison: EvalComparison, variant: EvalVariant): Workflow {
	const step = workflow.steps.find((item) => item.id === comparison.stepId);
	if (step?.type !== "agent" || step.enabled === false) throw new Error("Choose an enabled agent step to compare.");
	if (!workflow.steps.some((item) => item.type === "judge" && item.enabled !== false)) throw new Error("A comparison needs an enabled VerilogEval judge.");
	if (workflow.steps.some((item) => item.enabled !== false && item.pause)) throw new Error("Turn off step pauses before comparing variants.");

	const candidate = variant === "candidate";
	const next = { ...step };
	if (comparison.kind === "skill") {
		const switchSkill = (skills: string[] = []) => candidate
			? [...new Set([...skills, comparison.skill])]
			: skills.filter((name) => name !== comparison.skill);
		next.skills = switchSkill(step.skills);
		next.excludedSkills = candidate
			? step.excludedSkills?.filter((name) => name !== comparison.skill)
			: [...new Set([...(step.excludedSkills ?? []), comparison.skill])];
		if (step.retry?.skills) next.retry = { ...step.retry, skills: switchSkill(step.retry.skills) };
	} else if (comparison.kind === "mcp") {
		next.excludedMcpServers = candidate
			? step.excludedMcpServers?.filter((name) => name !== comparison.serverName)
			: [...new Set([...(step.excludedMcpServers ?? []), comparison.serverName])];
	} else {
		if (step.referenceContext) throw new Error("Choose a step without an existing fixed reference.");
		if (candidate) next.referenceContext = { kind: comparison.kind, source: comparison.source, text: comparison.text };
	}
	return { ...workflow, steps: workflow.steps.map((item) => item.id === step.id ? next : item) };
}
