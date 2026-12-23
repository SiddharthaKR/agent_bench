/**
 * Optional embedding search for the knowledge library, the same idea as `rag.py ingest --embed` in the standalone RAG:
 * every passage gets a vector from an OpenAI-compatible `/embeddings` endpoint (Ollama, LM Studio) when a document is
 * added or edited, and a search fuses the keyword ranking with the vector ranking (reciprocal rank fusion, k = 60).
 * Vectors are kept in `<library>/.index/embeddings.json`, tied to one server address and model: choosing another model
 * embeds every document again. Without a model, or when the server cannot be reached, search stays keyword-only.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

export interface EmbedSetup { server: string; model: string; baseUrl: string; apiKey?: string }

/** The resolved embedding setup (loadConfig adds the server address); a saved-only entry has none. */
export function embedSetupOf(embed: { server: string; model: string } | EmbedSetup | undefined): EmbedSetup | undefined {
	return embed && "baseUrl" in embed && embed.baseUrl ? embed : undefined;
}

export interface EmbedStatus {
	server: string;
	model: string;
	/** Documents whose current text has vectors. */
	embedded: number;
	total: number;
	running: boolean;
	error?: string;
}

/** The passage fields the index needs; library.ts owns the passages themselves. */
export interface EmbedPassage { heading: string; text: string }

interface IndexedDoc { mtimeMs: number; size: number; vectors: Record<string, number[]> }
// Version 2: passages split after a long section start at the next heading (library.ts), so older keys no longer match.
interface IndexFile { version: 2; baseUrl: string; model: string; docs: Record<string, IndexedDoc> }

type FetchFn = typeof fetch;
const BATCH = 16;
const EMBED_CHARS = 2_000;
const TIMEOUT_MS = 120_000;
/** A question is one short text: a server that takes longer is treated as down, and search uses keywords. */
const QUERY_TIMEOUT_MS = 20_000;

export function passageKey(passage: EmbedPassage): string {
	return createHash("sha1").update(`${passage.heading}\n${passage.text}`).digest("hex").slice(0, 16);
}

function embedInput(passage: EmbedPassage): string {
	const text = passage.heading ? `${passage.heading}\n${passage.text}` : passage.text;
	return text.length > EMBED_CHARS ? text.slice(0, EMBED_CHARS) : text;
}

function indexFile(dir: string): string {
	return path.join(dir, ".index", "embeddings.json");
}

async function readIndex(dir: string, setup: EmbedSetup): Promise<IndexFile> {
	try {
		const saved = JSON.parse(await readFile(indexFile(dir), "utf8")) as IndexFile;
		if (saved.version === 2 && saved.baseUrl === setup.baseUrl && saved.model === setup.model && saved.docs) return saved;
	} catch { /* missing or unreadable: start again */ }
	return { version: 2, baseUrl: setup.baseUrl, model: setup.model, docs: {} };
}

async function writeIndex(dir: string, index: IndexFile): Promise<void> {
	const file = indexFile(dir);
	await mkdir(path.dirname(file), { recursive: true });
	const temp = `${file}.${process.pid}.tmp`;
	await writeFile(temp, JSON.stringify(index));
	await rename(temp, file);
}

/** Vectors for texts, in order. Throws a plain sentence when the server or model cannot embed. */
export async function embedTexts(setup: EmbedSetup, texts: string[], fetchFn: FetchFn = fetch, timeoutMs = TIMEOUT_MS): Promise<number[][]> {
	const vectors: number[][] = [];
	for (let start = 0; start < texts.length; start += BATCH) {
		const input = texts.slice(start, start + BATCH);
		let response: Response;
		try {
			response = await fetchFn(`${setup.baseUrl.replace(/\/+$/, "")}/embeddings`, {
				method: "POST",
				headers: { "content-type": "application/json", ...(setup.apiKey ? { authorization: `Bearer ${setup.apiKey}` } : {}) },
				body: JSON.stringify({ model: setup.model, input }),
				signal: AbortSignal.timeout(timeoutMs),
			});
		} catch {
			throw new Error(`The embedding server ${setup.server} could not be reached.`);
		}
		if (!response.ok) throw new Error(`The embedding server ${setup.server} refused model ${setup.model} (HTTP ${response.status}). Choose an embedding model.`);
		const body = await response.json().catch(() => undefined) as { data?: { embedding?: unknown; index?: number }[] } | undefined;
		const data = [...(body?.data ?? [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
		if (data.length !== input.length || !data.every((item) => Array.isArray(item.embedding) && item.embedding.length > 0)) {
			throw new Error(`Model ${setup.model} did not return embeddings. Choose an embedding model.`);
		}
		vectors.push(...data.map((item) => (item.embedding as number[]).map((value) => Math.round(value * 1e6) / 1e6)));
	}
	if (vectors.some((vector) => vector.length !== vectors[0]!.length)) throw new Error(`Model ${setup.model} returned vectors of different lengths.`);
	return vectors;
}

const statuses = new Map<string, EmbedStatus>();
const queues = new Map<string, Promise<unknown>>();

export interface LibraryDocInfo { name: string; mtimeMs: number; size: number }

/**
 * Brings the index up to date: embeds new or changed documents, forgets deleted ones. Runs one at a time per library;
 * a failure keeps the vectors already made and is reported in the status.
 */
export function syncEmbeddings(
	dir: string,
	setup: EmbedSetup,
	docs: () => Promise<LibraryDocInfo[]>,
	passages: (name: string) => Promise<EmbedPassage[]>,
	fetchFn: FetchFn = fetch,
): Promise<EmbedStatus> {
	const run = async (): Promise<EmbedStatus> => {
		const list = await docs();
		const status: EmbedStatus = { server: setup.server, model: setup.model, embedded: 0, total: list.length, running: true };
		statuses.set(dir, status);
		const index = await readIndex(dir, setup);
		for (const name of Object.keys(index.docs)) if (!list.some((doc) => doc.name === name)) delete index.docs[name];
		try {
			for (const doc of list) {
				const saved = index.docs[doc.name];
				if (saved && saved.mtimeMs === doc.mtimeMs && saved.size === doc.size) { status.embedded++; continue; }
				const parts = await passages(doc.name);
				const vectors = parts.length ? await embedTexts(setup, parts.map(embedInput), fetchFn) : [];
				index.docs[doc.name] = { mtimeMs: doc.mtimeMs, size: doc.size, vectors: Object.fromEntries(parts.map((part, i) => [passageKey(part), vectors[i]!])) };
				status.embedded++;
				await writeIndex(dir, index);
			}
			await writeIndex(dir, index);
		} catch (error) {
			status.error = error instanceof Error ? error.message : String(error);
			// Keep a partly built index, but never replace another model's vectors with an empty one.
			if (Object.keys(index.docs).length > 0) await writeIndex(dir, index).catch(() => {});
		}
		status.running = false;
		return { ...status };
	};
	const next = (queues.get(dir) ?? Promise.resolve()).then(run, run);
	queues.set(dir, next.catch(() => {}));
	return next;
}

/** The last known state, or one read from the index when nothing has run since the app started. */
export async function embeddingStatus(dir: string, setup: EmbedSetup, docs: LibraryDocInfo[]): Promise<EmbedStatus> {
	const live = statuses.get(dir);
	if (live?.running && live.model === setup.model && live.server === setup.server) return { ...live };
	const index = await readIndex(dir, setup);
	const embedded = docs.filter((doc) => index.docs[doc.name]?.mtimeMs === doc.mtimeMs && index.docs[doc.name]?.size === doc.size).length;
	const error = live && live.model === setup.model && live.server === setup.server ? live.error : undefined;
	return { server: setup.server, model: setup.model, embedded, total: docs.length, running: false, ...(error ? { error } : {}) };
}

function cosine(a: number[], b: number[]): number {
	let dot = 0, na = 0, nb = 0;
	for (let i = 0; i < a.length && i < b.length; i++) { dot += a[i]! * b[i]!; na += a[i]! * a[i]!; nb += b[i]! * b[i]!; }
	return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/**
 * Passage ids (`<doc>\u0000<key>`) ranked by similarity to the question, best first; undefined when no document has
 * vectors for this model yet. Passages whose document is not embedded are left out, so keywords alone find them.
 */
export async function denseRanking(dir: string, setup: EmbedSetup, question: string, fetchFn: FetchFn = fetch, limit = 10): Promise<string[] | undefined> {
	const index = await readIndex(dir, setup);
	const candidates = Object.entries(index.docs).flatMap(([name, doc]) => Object.entries(doc.vectors).map(([key, vector]) => ({ id: `${name}\u0000${key}`, vector })));
	if (candidates.length === 0) return undefined;
	const [query] = await embedTexts(setup, [question], fetchFn, QUERY_TIMEOUT_MS);
	return candidates.map((c) => ({ id: c.id, score: cosine(query!, c.vector) }))
		.sort((x, y) => y.score - x.score).slice(0, limit).map((c) => c.id);
}

/** Reciprocal rank fusion, as in rag.py: each list adds 1 / (k + rank). */
export function fuseRankings(lists: string[][], k = 60): Map<string, number> {
	const scores = new Map<string, number>();
	for (const list of lists) list.forEach((id, rank) => scores.set(id, (scores.get(id) ?? 0) + 1 / (k + rank + 1)));
	return scores;
}
