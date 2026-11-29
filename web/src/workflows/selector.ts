import type { Workflow, WorkflowGroup as WorkflowGroupId } from "../../../src/shared/api.ts";

export type { WorkflowGroupId };

export interface WorkflowGroup {
	id: WorkflowGroupId;
	label: string;
	items: Workflow[];
}

export const WORKFLOW_GROUPS: readonly { id: WorkflowGroupId; label: string }[] = [
	{ id: "yours", label: "Your workflows" },
	{ id: "starters", label: "Daily starters" },
	{ id: "examples", label: "Examples" },
	{ id: "evaluation", label: "Evaluation" },
];

export function workflowGroup(workflow: Workflow): WorkflowGroupId {
	return workflow.group ?? "yours";
}

export function groupWorkflows(workflows: readonly Workflow[], query: string, evalLoaded: boolean): WorkflowGroup[] {
	const needle = query.trim().toLowerCase();
	const buckets: Record<WorkflowGroupId, Workflow[]> = {
		yours: [],
		starters: [],
		examples: [],
		evaluation: [],
	};
	for (const workflow of workflows) {
		const name = (workflow.name || "Unnamed workflow").toLowerCase();
		const desc = (workflow.description ?? "").toLowerCase();
		if (needle && !name.includes(needle) && !desc.includes(needle)) continue;
		buckets[workflowGroup(workflow)].push(workflow);
	}
	return WORKFLOW_GROUPS
		.map((group) => ({ ...group, items: buckets[group.id] }))
		.filter((group) => group.items.length > 0 && (evalLoaded || group.id !== "evaluation"));
}

export function nextHighlightIndex(current: number, total: number, key: "ArrowDown" | "ArrowUp"): number {
	if (total <= 0) return -1;
	if (key === "ArrowDown") return current < 0 ? 0 : (current + 1) % total;
	return current <= 0 ? total - 1 : current - 1;
}

export function pickInitialWorkflow(workflows: readonly { id: string }[], rememberedId: string | null): string {
	return workflows.some((item) => item.id === rememberedId) ? rememberedId! : (workflows[0]?.id ?? "");
}

export function lastWorkflow(folder: string, id?: string): string | null {
	try {
		const key = "ab.workflow." + folder;
		if (id !== undefined) localStorage.setItem(key, id);
		return localStorage.getItem(key);
	} catch {
		return null;
	}
}
