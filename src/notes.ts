import { lstat, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { readReply, type ServerConfig } from "./model.ts";
import { NOTES_PATH } from "./tools/update_notes.ts";

export const NOTES_ARCHIVE_DIR = ".agentbench/notes-archive";

export const NOTE_DRAFT_SYSTEM_PROMPT = [
	"Write a short project note from the provided work log.",
	"Include only important decisions, fixes, code locations or short snippets, and results.",
	"Format as a few concise bullet lines (- ...), at most 800 characters total, with no chatter or intro.",
].join(" ");

export function appendNote(existing: string, draft: string, date: string): string {
	const cleanDraft = draft.replace(/\r\n?/g, "\n").trim();
	if (!cleanDraft) return existing;
	const block = `## ${date}\n${cleanDraft}\n`;
	const cleanExisting = existing.replace(/\r\n?/g, "\n").trimEnd();
	return cleanExisting ? `${cleanExisting}\n\n${block}` : block;
}

export async function readNotes(folder: string): Promise<string> {
	try {
		return (await readFile(path.join(folder, NOTES_PATH), "utf8")).replace(/\r\n?/g, "\n");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
		throw error;
	}
}

export async function writeNotes(folder: string, text: string, limit: number): Promise<void> {
	if (!Number.isInteger(limit) || limit < 1) throw new Error("Notes limit must be a positive integer.");
	const normalized = text.replace(/\r\n?/g, "\n");
	if (normalized.length > limit) {
		throw new Error(`Notes must be at most ${limit} characters (got ${normalized.length}).`);
	}
	const target = path.join(folder, NOTES_PATH);
	await mkdir(path.dirname(target), { recursive: true });
	await writeFile(target, normalized, "utf8");
}

function formatStamp(now: Date): string {
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

export async function archiveNotes(folder: string, now = new Date()): Promise<{ path: string }> {
	const src = path.join(folder, NOTES_PATH);
	const info = await lstat(src).catch(() => null);
	if (!info?.isFile()) throw new Error("No project notes to archive.");
	const archiveDir = path.join(folder, NOTES_ARCHIVE_DIR);
	await mkdir(archiveDir, { recursive: true });
	const stamp = formatStamp(now);
	let candidate = `${stamp}.md`;
	let suffix = 0;
	while (await lstat(path.join(archiveDir, candidate)).catch(() => null)) {
		suffix += 1;
		candidate = `${stamp}-${suffix}.md`;
	}
	await rename(src, path.join(archiveDir, candidate));
	return { path: `${NOTES_ARCHIVE_DIR}/${candidate}` };
}

export async function draftNotes(input: {
	server: ServerConfig;
	source: string;
	fetchFn?: typeof fetch;
}): Promise<string> {
	const fetchFn = input.fetchFn ?? fetch;
	const response = await fetchFn(`${input.server.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
		method: "POST",
		signal: AbortSignal.timeout((input.server.seconds ?? 120) * 1000),
		headers: {
			"content-type": "application/json",
			...(input.server.apiKey ? { authorization: `Bearer ${input.server.apiKey}` } : {}),
		},
		body: JSON.stringify({
			...input.server.extra,
			model: input.server.model,
			stream: false,
			...(input.server.temperature !== undefined ? { temperature: input.server.temperature } : {}),
			messages: [
				{ role: "system", content: NOTE_DRAFT_SYSTEM_PROMPT },
				{ role: "user", content: input.source },
			],
		}),
	});
	if (!response.ok) {
		throw new Error(`Model server answered ${response.status}: ${(await response.text().catch(() => "")).slice(0, 300)}`);
	}
	const reply = await readReply(response);
	const draft = reply.text.trim();
	if (!draft) throw new Error("Model returned an empty note draft.");
	return draft;
}
