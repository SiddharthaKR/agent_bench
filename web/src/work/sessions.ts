import type { CreateSessionRequest, CreateSessionResponse } from "../../../src/shared/api.ts";
import type { CheckpointInfo, RestorePreview, RestoreTarget, SessionMode } from "./safety.ts";
import { japanese } from "../i18n.ts";

export interface SessionInfo {
	id: string;
	title: string;
	agent: string;
	/** REL3-F: an FPGA Factory session. */
	factory?: boolean;
	server: string;
	askFirst: boolean;
	yolo?: boolean;
	mode?: SessionMode;
	effort?: string;
}

export async function sessionRequest<T>(url: string, method = "GET", title?: string): Promise<T> {
	const response = await fetch("/api/sessions" + url, {
		method,
		headers: title === undefined ? undefined : { "content-type": "application/json" },
		body: title === undefined ? undefined : JSON.stringify({ title }),
	});
	const data = await response.json();
	if (!response.ok) throw new Error(data.error ?? "Session request failed.");
	return data as T;
}

async function sessionPost<T>(url: string, body?: unknown): Promise<T> {
	const response = await fetch("/api/sessions" + url, {
		method: "POST",
		headers: body === undefined ? undefined : { "content-type": "application/json" },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	const data = await response.json();
	if (!response.ok) throw new Error(data.error ?? "Session request failed.");
	return data as T;
}

export function lastSession(folder: string, id?: string) {
	try {
		const key = "ab.session." + folder;
		if (id !== undefined) localStorage.setItem(key, id);
		return localStorage.getItem(key);
	} catch { return null; }
}

export async function compactSession(id: string): Promise<{ ok: true }> {
	return sessionRequest<{ ok: true }>(`/${encodeURIComponent(id)}/compact`, "POST");
}

export async function fetchSessionSummary(id: string): Promise<{ summary: string }> {
	return sessionRequest<{ summary: string }>(`/${encodeURIComponent(id)}/summary`);
}

export async function createSessionWithMode(
	request: CreateSessionRequest & { mode: SessionMode; branch?: boolean },
): Promise<CreateSessionResponse> {
	return sessionPost<CreateSessionResponse>("", { ...request, ...(japanese ? { responseLanguage: "ja" } : {}) });
}

export async function setSessionMode(id: string, mode: SessionMode): Promise<{ ok: true }> {
	return sessionPost<{ ok: true }>(`/${encodeURIComponent(id)}/mode`, { mode });
}

export async function setSessionEffort(id: string, effort: string): Promise<{ ok: true }> {
	return sessionPost<{ ok: true }>(`/${encodeURIComponent(id)}/effort`, { effort: effort || null });
}

export async function listCheckpoints(id: string): Promise<CheckpointInfo[]> {
	return sessionRequest<CheckpointInfo[]>(`/${encodeURIComponent(id)}/checkpoints`);
}

export async function previewRestore(id: string, turn: number): Promise<RestorePreview> {
	return sessionRequest<RestorePreview>(`/${encodeURIComponent(id)}/restore-preview?turn=${encodeURIComponent(String(turn))}`);
}

export async function restoreCheckpoint(
	id: string,
	turn: number,
	target: RestoreTarget,
	overwriteConflicts?: string[],
): Promise<{ ok: true; restored: string[]; skipped?: string[]; notRestorable: string[] }> {
	return sessionPost<{ ok: true; restored: string[]; skipped?: string[]; notRestorable: string[] }>(
		`/${encodeURIComponent(id)}/restore`,
		{ turn, target, ...(overwriteConflicts && overwriteConflicts.length > 0 ? { overwriteConflicts } : {}) },
	);
}
