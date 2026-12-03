import type { RunStatus, Workflow, WorkflowRunState } from "../../../src/shared/api.ts";
import type { SavedStepAttempts } from "../../../src/shared/workflow-attempts.ts";

export interface SavedRunSummary {
	id: string;
	workflowId: string;
	workflowName: string;
	taskLine: string;
	status: RunStatus | "interrupted";
	startedAt: string;
	endedAt?: string;
	seconds: number;
	folder: string;
}

export interface SavedRunDetail {
	id: string;
	workflow: Workflow;
	task: string;
	folder: string;
	server: string;
	model?: string;
	fromStep?: string | number;
	toStep?: string | number;
	state: Omit<WorkflowRunState, "status"> & { status: RunStatus | "interrupted" };
	stepAttempts?: SavedStepAttempts;
	startedAt: string;
	endedAt?: string;
	live: boolean;
}

async function callJson<T>(method: string, url: string): Promise<T> {
	const response = await fetch(url, { method });
	const data = (await response.json().catch(() => ({}))) as { error?: string };
	if (!response.ok) throw new Error(data.error ?? `The server answered ${response.status}.`);
	return data as T;
}

export const runsApi = {
	list: () => callJson<SavedRunSummary[]>("GET", "/api/runs"),
	get: (id: string) => callJson<SavedRunDetail>("GET", `/api/runs/${encodeURIComponent(id)}`),
	remove: (id: string) => callJson<{ ok: true }>("DELETE", `/api/runs/${encodeURIComponent(id)}`),
};
