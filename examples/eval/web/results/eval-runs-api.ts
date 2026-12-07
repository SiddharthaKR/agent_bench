import type { EvalRunState, StartEvalRequest } from "../../src/eval-types.ts";

export interface SavedEvalSummary {
	id: string;
	workflowId: string;
	workflowName: string;
	server: string;
	model?: string;
	repeats: number;
	status: EvalRunState["status"] | "interrupted";
	startedAt: string;
	endedAt?: string;
	seconds: number;
	doneCount: number;
	totalCount: number;
	passCount: number;
	judgePasses?: { name: string; passCount: number }[];
}

export interface SavedEvalDetail {
	id: string;
	workflowId: string;
	workflowName: string;
	server: string;
	model?: string;
	repeats: number;
	state: Omit<EvalRunState, "status"> & { status: EvalRunState["status"] | "interrupted" };
	startedAt: string;
	endedAt?: string;
	live: boolean;
}

async function callJson<T>(method: string, url: string, body?: unknown): Promise<T> {
	const response = await fetch(url, {
		method,
		headers: body === undefined ? undefined : { "content-type": "application/json" },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	const data = (await response.json().catch(() => ({}))) as { error?: string };
	if (!response.ok) throw new Error(data.error ?? `The server answered ${response.status}.`);
	return data as T;
}

export const evalRunsApi = {
	list: () => callJson<SavedEvalSummary[]>("GET", "/api/verilog-eval/runs"),
	get: (id: string) => callJson<SavedEvalDetail>("GET", `/api/verilog-eval/runs/${encodeURIComponent(id)}`),
	remove: (id: string) => callJson<{ ok: true }>("DELETE", `/api/verilog-eval/runs/${encodeURIComponent(id)}`),
	start: (req: StartEvalRequest) => callJson<{ id: string }>("POST", "/api/verilog-eval/runs", req),
};
