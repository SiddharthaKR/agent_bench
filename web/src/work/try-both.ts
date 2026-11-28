import type { SessionEvent } from "../../../src/shared/api.ts";

export interface TryBothChange {
	path: string;
	kind: "M" | "A" | "D" | "?";
	diff: string;
}

export interface TryBothStateResponse {
	id: string;
	serverA: string;
	serverB: string;
	sessionAId: string;
	sessionBId: string;
	eventsA: SessionEvent[];
	eventsB: SessionEvent[];
	changesA: TryBothChange[];
	changesB: TryBothChange[];
	done: boolean;
}

export function canTryOnBoth(servers: readonly { id: string }[]): boolean {
	return servers.length >= 2;
}

export function defaultTryServers(servers: readonly { id: string }[], currentServer: string): [string, string] {
	if (servers.length < 2) return [currentServer, currentServer];
	const idx = servers.findIndex((s) => s.id === currentServer);
	const first = idx >= 0 ? servers[idx]!.id : servers[0]!.id;
	const next = servers[(idx >= 0 ? idx + 1 : 1) % servers.length]!.id;
	return [first, next];
}

export async function startTryBoth(body: {
	agent: string;
	folder: string;
	serverA: string;
	serverB: string;
	text: string;
}): Promise<{ id: string }> {
	const response = await fetch("/api/try-both", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
	const data = (await response.json().catch(() => ({}))) as { id?: string; error?: string };
	if (!response.ok) throw new Error(data.error ?? "Failed to start Try on both.");
	return { id: data.id! };
}

export async function fetchTryBoth(id: string): Promise<TryBothStateResponse> {
	const response = await fetch(`/api/try-both/${encodeURIComponent(id)}`);
	const data = (await response.json().catch(() => ({}))) as TryBothStateResponse & { error?: string };
	if (!response.ok) throw new Error(data.error ?? "Failed to load Try on both.");
	return data;
}

export async function keepTryBothChoice(id: string, choice: "a" | "b"): Promise<{ ok: true; copied: string[] }> {
	const response = await fetch(`/api/try-both/${encodeURIComponent(id)}/keep`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ choice }),
	});
	const data = (await response.json().catch(() => ({}))) as { ok: true; copied: string[]; error?: string };
	if (!response.ok) throw new Error(data.error ?? "Failed to keep attempt.");
	return data;
}

export async function discardTryBothRun(id: string): Promise<{ ok: true }> {
	const response = await fetch(`/api/try-both/${encodeURIComponent(id)}/discard`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({}),
	});
	const data = (await response.json().catch(() => ({}))) as { ok: true; error?: string };
	if (!response.ok) throw new Error(data.error ?? "Failed to discard.");
	return data;
}
