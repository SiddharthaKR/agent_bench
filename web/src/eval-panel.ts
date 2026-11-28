/** The VerilogEval panel belongs only under workflows that score with a judge step. */
export function showsEvalPanel(workflow: { steps: { type: string }[] }): boolean {
	return workflow.steps.some((step) => step.type === "judge");
}
