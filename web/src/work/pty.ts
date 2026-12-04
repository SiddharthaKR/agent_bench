export interface PtyInfo {
	id: string;
	folder: string;
	title: string;
	alive: boolean;
}

export type PtyEvent =
	| { type: "data"; data: string }
	| { type: "open-folder"; folder: string }
	| { type: "exit"; code: number | null };

export class PtyUnavailableError extends Error {
	constructor(message: string) {
		super(message);
	}
}

async function ptyJson<T>(url: string, init?: RequestInit): Promise<T> {
	const response = await fetch(url, init);
	const data = (await response.json().catch(() => ({}))) as { error?: string };
	if (response.status === 501) {
		throw new PtyUnavailableError(data.error ?? "Real terminal unavailable.");
	}
	if (!response.ok) {
		throw new Error(data.error ?? `The server answered ${response.status}.`);
	}
	return data as T;
}

export function listPtys(): Promise<PtyInfo[]> {
	return ptyJson<PtyInfo[]>("/api/pty");
}

export function createPty(folder: string, cols: number, rows: number): Promise<{ id: string }> {
	return ptyJson<{ id: string }>("/api/pty", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ folder, cols, rows }),
	});
}

export function sendPtyInput(id: string, data: string): Promise<{ ok: true }> {
	return ptyJson<{ ok: true }>(`/api/pty/${encodeURIComponent(id)}/input`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ data }),
	});
}

export function resizePty(id: string, cols: number, rows: number): Promise<{ ok: true }> {
	return ptyJson<{ ok: true }>(`/api/pty/${encodeURIComponent(id)}/resize`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ cols, rows }),
	});
}

export function killPty(id: string): Promise<{ ok: true }> {
	return ptyJson<{ ok: true }>(`/api/pty/${encodeURIComponent(id)}/kill`, {
		method: "POST",
	});
}

export const ptyStreamUrl = (id: string) => `/api/pty/${encodeURIComponent(id)}/stream`;
