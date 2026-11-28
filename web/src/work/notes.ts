import type { FeedItem } from "./reduce.ts";

export function todayDate(now = new Date()): string {
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function appendNote(existing: string, draft: string, date: string): string {
	const cleanDraft = draft.replace(/\r\n?/g, "\n").trim();
	if (!cleanDraft) return existing;
	const block = `## ${date}\n${cleanDraft}\n`;
	const cleanExisting = existing.replace(/\r\n?/g, "\n").trimEnd();
	return cleanExisting ? `${cleanExisting}\n\n${block}` : block;
}

export function nextNotesLimit(limit: 4000 | 8000 | 16000): 8000 | 16000 | null {
	if (limit === 4000) return 8000;
	if (limit === 8000) return 16000;
	return null;
}

export function buildChatNotesSource(items: readonly FeedItem[], files: readonly string[], maxChars = 12000): string {
	const filesLine = files.length > 0 ? `Changed files: ${files.join(", ")}` : "";
	const entries: string[] = [];
	for (const item of items) {
		if (item.type === "user" && item.text.trim()) entries.push(`User: ${item.text.trim()}`);
		else if (item.type === "agent" && item.text.trim()) entries.push(`Agent: ${item.text.trim()}`);
	}
	const kept: string[] = [];
	let used = filesLine ? filesLine.length + 2 : 0;
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i]!;
		const cost = entry.length + (kept.length > 0 ? 2 : 0);
		if (used + cost > maxChars) {
			if (kept.length === 0 && maxChars > used) {
				kept.unshift(entry.slice(-(maxChars - used)));
			}
			break;
		}
		kept.unshift(entry);
		used += cost;
	}
	if (filesLine) kept.push(filesLine);
	return kept.join("\n\n").slice(-maxChars);
}

async function readJsonOrThrow<T>(response: Response, fallback: string): Promise<T> {
	const data = (await response.json().catch(() => ({}))) as { error?: string };
	if (!response.ok) throw new Error(data.error ?? fallback);
	return data as T;
}

export async function fetchNotes(folder: string): Promise<string> {
	const response = await fetch(`/api/notes?${new URLSearchParams({ folder })}`);
	const data = await readJsonOrThrow<{ text: string }>(response, "Could not load project notes.");
	return data.text;
}

export async function saveNotes(folder: string, text: string, limit: number): Promise<void> {
	const response = await fetch("/api/notes", {
		method: "PUT",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ folder, text, limit }),
	});
	await readJsonOrThrow<{ ok: true }>(response, "Could not save project notes.");
}

export async function archiveNotes(folder: string): Promise<{ path: string }> {
	const response = await fetch("/api/notes/archive", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ folder }),
	});
	return readJsonOrThrow<{ path: string }>(response, "Could not archive project notes.");
}

export async function draftNotes(folder: string, server: string, source: string): Promise<string> {
	const response = await fetch("/api/notes/draft", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ folder, server, source }),
	});
	const data = await readJsonOrThrow<{ draft: string }>(response, "Could not draft project notes.");
	return data.draft;
}
