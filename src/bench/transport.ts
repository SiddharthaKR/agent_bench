/** Talks to an Agent Bench server over HTTP. The app's server and the standalone one are the same code. */
import type { AppConfig, CreateSessionRequest, SessionEvent } from "../shared/api.ts";

export interface SavedSession {
	id: string;
	title: string;
	agent: string;
	server: string;
	folder: string;
	askFirst: boolean;
	mode?: "act" | "plan";
	updatedAt: string;
}

export async function call<T>(base: string, method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
	const response = await fetch(base + path, {
		method,
		headers: body === undefined ? undefined : { "content-type": "application/json" },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	const data = await response.json().catch(() => ({})) as { error?: string };
	if (!response.ok) throw new Error(data.error ?? `Request failed (${response.status}).`);
	return data as T;
}

const session = (id: string, action = "") => `/api/sessions/${encodeURIComponent(id)}${action}`;

export const api = (base: string) => ({
	config: () => call<AppConfig>(base, "GET", "/api/config"),
	list: (folder: string) => call<SavedSession[]>(base, "GET", `/api/sessions?folder=${encodeURIComponent(folder)}`),
	create: (request: CreateSessionRequest & { mode: "act" | "plan" }) => call<{ id: string }>(base, "POST", "/api/sessions", request),
	open: (id: string) => call<SavedSession>(base, "GET", session(id)),
	send: (id: string, text: string) => call(base, "POST", session(id, "/message"), { text }),
	stop: (id: string) => call(base, "POST", session(id, "/stop")),
	resolve: (id: string, proposalId: string, accept: boolean) => call(base, "POST", session(id, "/resolve"), { proposalId, accept }),
	answer: (id: string, questionId: string, text: string) => call(base, "POST", session(id, "/answer"), { questionId, text }),
	mode: (id: string, mode: "act" | "plan") => call(base, "POST", session(id, "/mode"), { mode }),
	compact: (id: string) => call(base, "POST", session(id, "/compact")),
});

/** Split a server-sent-events text into JSON payloads; the unfinished tail is returned for the next chunk. */
export function parseSse(buffer: string): { events: unknown[]; rest: string } {
	const blocks = buffer.split("\n\n");
	const rest = blocks.pop() ?? "";
	const events: unknown[] = [];
	for (const block of blocks) {
		const data = block.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
		if (!data) continue;
		try { events.push(JSON.parse(data)); } catch { /* A damaged event is skipped. */ }
	}
	return { events, rest };
}

/** Follow one session's events until the signal aborts or the connection ends. */
export async function followEvents(base: string, id: string, onEvent: (event: SessionEvent) => void, signal: AbortSignal): Promise<void> {
	const response = await fetch(base + session(id, "/events"), { signal });
	if (!response.ok || !response.body) throw new Error(`Could not follow the session (${response.status}).`);
	const decoder = new TextDecoder();
	let buffer = "";
	for await (const chunk of response.body) {
		buffer += decoder.decode(chunk as Uint8Array, { stream: true });
		const parsed = parseSse(buffer);
		buffer = parsed.rest;
		for (const event of parsed.events) onEvent(event as SessionEvent);
	}
}
