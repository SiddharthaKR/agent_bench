import type { EvalCatalog, EvalJob, EvalJobRequest, EvalSuiteId } from "../src/dashboard-types.ts";

export interface CatalogPaths {
	rtllmRoot: string;
	cvdpRoot: string;
	pyrplSource: string;
	zcu208Source: string;
	cvdpDataset?: string;
	cvdpMode?: string;
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
	const response = await fetch(url, {
		method,
		headers: body === undefined ? undefined : { "content-type": "application/json" },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	const data = await response.json().catch(() => ({})) as { error?: string };
	if (!response.ok) throw new Error(data.error ?? `The server answered ${response.status}.`);
	return data as T;
}

export const dashboardApi = {
	catalog: (paths: CatalogPaths) => {
		const query = new URLSearchParams(Object.entries(paths).filter(([, value]) => value.trim()));
		return request<EvalCatalog>("GET", `/api/evals/catalog${query.size ? `?${query}` : ""}`);
	},
	list: () => request<EvalJob[]>("GET", "/api/evals/runs"),
	get: (id: string) => request<EvalJob>("GET", `/api/evals/runs/${encodeURIComponent(id)}`),
	start: (job: EvalJobRequest) => request<EvalJob>("POST", "/api/evals/runs", job),
	stop: (id: string) => request<{ ok: true }>("POST", `/api/evals/runs/${encodeURIComponent(id)}/stop`),
};

export const suiteLabels: Record<EvalSuiteId, string> = {
	performance: "Model and hardware",
	"verilog-eval": "Model quality",
	rtllm: "RTLLM",
	cvdp: "CVDP",
	project: "Project tasks",
};

export function modesForSuite(suite: Exclude<EvalSuiteId, "verilog-eval">): EvalJobRequest["mode"][] {
	if (suite === "performance") return ["raw"];
	return suite === "project" ? ["raw", "harness", "cheap", "opencode"] : ["raw", "harness"];
}

export function scopeJobRequest(request: EvalJobRequest): EvalJobRequest {
	const scoped = { ...request };
	if (request.suite !== "project") { delete scoped.task; delete scoped.pyrplSource; delete scoped.zcu208Source; }
	if (request.suite !== "project" || request.mode !== "harness" || !request.workflow) delete scoped.workflow;
	if (request.suite !== "project" || request.mode !== "opencode" || !request.ross) delete scoped.ross;
	if (request.suite !== "cvdp") delete scoped.dataset;
	if (request.suite === "cvdp") { delete scoped.repeats; delete scoped.seconds; }
	if (request.suite === "performance") { delete scoped.repeats; delete scoped.limit; }
	else delete scoped.servers;
	if (request.suite !== "rtllm" && request.suite !== "cvdp") delete scoped.root;
	if (request.suite !== "project" && (request.mode === "cheap" || request.mode === "opencode")) scoped.mode = "raw";
	return scoped;
}

export function canStartEvalRun(server: string, ready: boolean, loading: boolean, busy: boolean, hasActiveRun: boolean): boolean {
	return server.trim().length > 0 && ready && !loading && !busy && !hasActiveRun;
}
