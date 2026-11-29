import type { Workflow } from "../../../src/shared/api.ts";

export type WorkflowItem = Workflow & { description?: string };

export type WorkflowGroupId = "user" | "starters" | "examples" | "eval";

export interface WorkflowGroup {
	id: WorkflowGroupId;
	label: string;
	items: WorkflowItem[];
}

export const WORKFLOW_GROUPS: readonly { id: WorkflowGroupId; label: string }[] = [
	{ id: "user", label: "Your workflows" },
	{ id: "starters", label: "Daily starters" },
	{ id: "examples", label: "Examples" },
	{ id: "eval", label: "Evaluation" },
];

// IDs from the bundled workflows/ starters, examples/ samples, and examples/eval/workflows/ plug-in.
const STARTER_IDS = new Set([
	"bd-update",
	"fpga-block",
	"fpga-design-tb",
	"fpga-fast",
	"hls-kernel",
	"retry-until-pass",
	"tutorial-counter",
	"vitis-app",
	"vivado-feature",
]);

const EXAMPLE_IDS = new Set([
	"pyrpl-change",
	"zcu208-asg-scope",
	"zcu208-update",
]);

const EVAL_IDS = new Set([
	"cheap-first",
	"llm-perf",
	"verilog-compare",
	"verilog-raw",
]);

export function workflowGroup(workflow: WorkflowItem, evalLoaded: boolean): WorkflowGroupId {
	if (evalLoaded && (EVAL_IDS.has(workflow.id) || workflow.steps.some((step) => step.type === "judge" || step.type === "raw"))) {
		return "eval";
	}
	if (EXAMPLE_IDS.has(workflow.id)) return "examples";
	if (STARTER_IDS.has(workflow.id)) return "starters";
	return "user";
}

export function groupWorkflows(workflows: readonly WorkflowItem[], query: string, evalLoaded: boolean): WorkflowGroup[] {
	const needle = query.trim().toLowerCase();
	const buckets: Record<WorkflowGroupId, WorkflowItem[]> = {
		user: [],
		starters: [],
		examples: [],
		eval: [],
	};
	for (const workflow of workflows) {
		const name = (workflow.name || "Unnamed workflow").toLowerCase();
		const desc = (workflow.description ?? "").toLowerCase();
		if (needle && !name.includes(needle) && !desc.includes(needle)) continue;
		buckets[workflowGroup(workflow, evalLoaded)].push(workflow);
	}
	return WORKFLOW_GROUPS
		.map((group) => ({ ...group, items: buckets[group.id] }))
		.filter((group) => group.items.length > 0 && (evalLoaded || group.id !== "eval"));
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
