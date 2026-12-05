import type { EvalProblems, ResultRow, StartEvalRequest } from "../src/eval-types.ts";
import type { ProblemFile } from "../src/problem-files.ts";

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
	const response = await fetch(url, {
		method,
		headers: body === undefined ? undefined : { "content-type": "application/json" },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	const data = (await response.json().catch(() => ({}))) as { error?: string };
	if (!response.ok) throw new Error(data.error ?? `The server answered ${response.status}.`);
	return data as T;
}

export const evalApi = {
	results: () => call<ResultRow[]>("GET", "/api/results"),
	evalProblems: () => call<EvalProblems>("GET", "/api/verilog-eval/problems"),
	startEval: (request: StartEvalRequest) => call<{ id: string }>("POST", "/api/verilog-eval/runs", request),
	problemFiles: (id: string, problem: string) => call<ProblemFile[]>("GET", `/api/verilog-eval/runs/${encodeURIComponent(id)}/files?problem=${encodeURIComponent(problem)}`),
	stopEval: (id: string) => call<{ ok: true }>("POST", `/api/verilog-eval/runs/${id}/stop`),
};

export const evalEventsUrl = (id: string) => `/api/verilog-eval/runs/${id}/events`;
