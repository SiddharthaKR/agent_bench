import type { AgentDetail, AgentUpdate } from "../../src/shared/agents.ts";
/** Calls to the local server. Every screen goes through these. */
import type {
	AppConfig,
	CreateSessionRequest,
	CreateSessionResponse,
	RunWorkflowRequest,
	RunWorkflowResponse,
	TreeNode,
	Workflow,
	WorkflowStarter,
} from "../../src/shared/api.ts";
import type { TraceDetail, TraceInfo } from "../../src/shared/trace.ts";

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

const q = (params: Record<string, string>) => new URLSearchParams(params).toString();

export const api = {
	agents: (folder?: string) => call<AgentDetail[]>("GET", `/api/agents${folder ? `?${q({ folder })}` : ""}`),
	agent: (id: string) => call<AgentDetail>("GET", `/api/agents/${encodeURIComponent(id)}`),
	createAgent: (id: string, name: string) => call<AgentDetail>("POST", "/api/agents", { id, name }),
	saveAgent: (id: string, update: AgentUpdate, folder?: string) => call<AgentDetail>("PUT", `/api/agents/${encodeURIComponent(id)}${folder ? `?${q({ folder })}` : ""}`, update),
	deleteAgent: (id: string) => call<{ ok: true }>("DELETE", `/api/agents/${encodeURIComponent(id)}`),
	traces: () => call<TraceInfo[]>("GET", "/api/traces"),
	trace: (id: string) => call<TraceDetail>("GET", `/api/traces/${encodeURIComponent(id)}`),
	config: () => call<AppConfig>("GET", "/api/config"),
	serverModels: (serverId: string) => call<{ models: string[]; reachable: boolean; contexts?: Record<string, number> }>("GET", `/api/servers/${encodeURIComponent(serverId)}/models`),
	tree: (folder: string) => call<TreeNode[]>("GET", `/api/tree?${q({ folder })}`),
	readFile: (folder: string, path: string) => call<{ text: string }>("GET", `/api/file?${q({ folder, path })}`),
	writeFile: (folder: string, path: string, text: string) => call<{ ok: true }>("PUT", "/api/file", { folder, path, text }),
	createEntry: (folder: string, path: string, directory: boolean) => call<{ path: string }>("POST", "/api/file/create", { folder, path, directory }),
	renameEntry: (folder: string, from: string, to: string) => call<{ path: string }>("POST", "/api/file/rename", { folder, from, to }),
	deleteEntry: (folder: string, path: string) => call<{ ok: true }>("POST", "/api/file/delete", { folder, path }),

	createSession: (request: CreateSessionRequest) => call<CreateSessionResponse>("POST", "/api/sessions", request),
	/** request: what the user typed, when text also carries Work's context before it (REL3-G1). */
	sendMessage: (id: string, text: string, request?: string) => call<{ ok: true }>("POST", `/api/sessions/${id}/message`, { text, ...(request !== undefined && request !== text ? { request } : {}) }),
	answerSession: (id: string, questionId: string, text: string) => call<{ ok: true }>("POST", `/api/sessions/${id}/answer`, { questionId, text }),
	stopSession: (id: string) => call<{ ok: true }>("POST", `/api/sessions/${id}/stop`),
	resolveProposal: (id: string, proposalId: string, accept: boolean) =>
		call<{ ok: true }>("POST", `/api/sessions/${id}/resolve`, { proposalId, accept }),
	setAskFirst: (id: string, askFirst: boolean) => call<{ ok: true }>("POST", `/api/sessions/${id}/ask-first`, { askFirst }),
	setYolo: (id: string, yolo: boolean) => call<{ ok: true }>("POST", `/api/sessions/${id}/yolo`, { yolo }),

	workflows: () => call<Workflow[]>("GET", "/api/workflows"),
	workflowStarters: () => call<WorkflowStarter[]>("GET", "/api/workflow-starters"),
	addWorkflowStarter: (id: string) => call<Workflow>("POST", `/api/workflow-starters/${encodeURIComponent(id)}`),
	saveWorkflow: (workflow: Workflow) => call<{ ok: true }>("PUT", `/api/workflows/${workflow.id}`, workflow),
	deleteWorkflow: (id: string) => call<{ ok: true }>("DELETE", `/api/workflows/${id}`),
	startRun: (request: RunWorkflowRequest) => call<RunWorkflowResponse>("POST", "/api/runs", request),
	resumeRun: (id: string, fromStepId?: string) => call<{ ok: true }>("POST", `/api/runs/${id}/resume`, { fromStepId }),
	answerRun: (id: string, questionId: string, text: string) => call<{ ok: true }>("POST", `/api/runs/${id}/answer`, { questionId, text }),
	stopRun: (id: string) => call<{ ok: true }>("POST", `/api/runs/${id}/stop`),
};

/**
 * Listens to a server event stream. The server replays every past event first,
 * so the caller should start from an empty state. Returns a function that stops listening.
 */
export function listen<T>(url: string, onEvent: (event: T) => void, onOpen?: () => void): () => void {
	const source = new EventSource(url);
	if (onOpen) source.onopen = onOpen;
	source.onmessage = (message) => onEvent(JSON.parse(message.data) as T);
	return () => source.close();
}

export const sessionEventsUrl = (id: string) => `/api/sessions/${id}/events`;
export const runEventsUrl = (id: string) => `/api/runs/${id}/events`;
