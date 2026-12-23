/**
 * The knowledge library: plain-text documents the user adds in the Agents screen, shared by every agent and searched by
 * `knowledge_search`. Files live in one folder beside config.local.json (the repository in development, the user-data
 * folder when packaged). Text documents and PDFs (read page by page) are split into heading/paragraph passages and
 * ranked by lexical BM25: English words and identifiers as words, Japanese and other CJK text as character pairs.
 * When an embedding model is chosen, embeddings.ts adds a vector ranking and the two are fused.
 */
import { existsSync, readdirSync } from "node:fs";
import { cp, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { denseRanking, embeddingStatus, fuseRankings, passageKey, syncEmbeddings, type EmbedSetup, type EmbedStatus } from "./embeddings.ts";

export const KNOWLEDGE_EXTENSIONS = [".md", ".txt", ".rst", ".tcl", ".xdc", ".v", ".sv", ".vh", ".svh", ".vhd", ".vhdl", ".py", ".c", ".h", ".json", ".csv", ".yaml", ".yml", ".pdf"];
export const KNOWLEDGE_MAX_BYTES = 1_000_000;
export const KNOWLEDGE_PDF_MAX_BYTES = 20_000_000;
const PASSAGE_CHARS = 900;
const SHORT_SECTION_CHARS = 250;
const HIT_CHARS = 1_000;

/** agents: the agents that search this document; empty means every agent. */
export interface KnowledgeDoc { name: string; bytes: number; modified: string; preview: string; agents: string[] }
export interface KnowledgeHit { name: string; heading: string; text: string; score: number }
/** keyword: BM25 only; hybrid: BM25 fused with embeddings. note says why a chosen model was not used. */
export interface KnowledgeSearch { hits: KnowledgeHit[]; mode: "keyword" | "hybrid"; note?: string }

export function isPdf(name: string): boolean {
	return path.extname(name).toLowerCase() === ".pdf";
}

const pdfCache = new Map<string, { stamp: string; pages: string[] }>();

/** The text of each page; empty pages stay as "" so page numbers are right. */
async function pdfPages(file: string): Promise<string[]> {
	const info = await stat(file);
	const stamp = `${info.mtimeMs}:${info.size}`;
	const cached = pdfCache.get(file);
	if (cached?.stamp === stamp) return cached.pages;
	const { extractText, getDocumentProxy } = await import("unpdf");
	const pdf = await getDocumentProxy(new Uint8Array(await readFile(file)));
	const { text } = await extractText(pdf, { mergePages: false });
	const pages = (Array.isArray(text) ? text : [text]).map((page) => page.replace(/[ \t]+\n/g, "\n").trim());
	pdfCache.set(file, { stamp, pages });
	return pages;
}

export class KnowledgeError extends Error {}

/** The library folder for a data folder: beside config.local.json. */
export function knowledgeDir(root: string, configLocal?: string): string {
	return path.join(configLocal ? path.dirname(configLocal) : root, "knowledge");
}

/**
 * The packaged app keeps the library in its user-data folder. The first start copies the shipped starter documents
 * there; after that the user's own list is never overwritten, even when they delete every document.
 */
export async function seedKnowledge(root: string, dataDir: string): Promise<void> {
	const shipped = path.join(root, "knowledge");
	const target = path.join(dataDir, "knowledge");
	if (path.resolve(shipped) === path.resolve(target) || existsSync(target) || !existsSync(shipped)) return;
	await cp(shipped, target, { recursive: true, errorOnExist: false, force: false });
}

function allowedExtension(name: string): boolean {
	return KNOWLEDGE_EXTENSIONS.includes(path.extname(name).toLowerCase());
}

/** A file name inside the library: no folders, a known text extension, nothing hidden. */
export function checkKnowledgeName(name: string): string {
	const trimmed = name.trim();
	if (!trimmed || trimmed.length > 120 || trimmed !== path.basename(trimmed) || /[\\/:*?"<>|\u0000-\u001f]/.test(trimmed) || trimmed.startsWith(".")) {
		throw new KnowledgeError(`"${name}" is not a valid document name. Use a plain file name such as notes.md.`);
	}
	if (!allowedExtension(trimmed)) throw new KnowledgeError(`"${trimmed}" is not a text document. Use one of: ${KNOWLEDGE_EXTENSIONS.join(", ")}.`);
	return trimmed;
}

function previewOf(text: string): string {
	const line = text.split(/\r?\n/).map((l) => l.replace(/^#+\s*/, "").trim()).find(Boolean) ?? "";
	return line.length > 120 ? `${line.slice(0, 119)}…` : line;
}

/** True when the library folder holds at least one document (used to offer knowledge_search). */
export function hasKnowledge(dir: string | undefined): boolean {
	if (!dir || !existsSync(dir)) return false;
	try { return readdirSync(dir).some((name) => !name.startsWith(".") && allowedExtension(name)); } catch { return false; }
}

/** The library's agent tags, kept beside the documents (hidden from the list): document name → agent ids. */
const AGENTS_FILE = ".agents.json";
const AGENT_ID = /^[\w.+-]{1,80}$/;

export async function knowledgeAgents(dir: string): Promise<Record<string, string[]>> {
	let parsed: unknown;
	try { parsed = JSON.parse(await readFile(path.join(dir, AGENTS_FILE), "utf8")); } catch { return {}; }
	const out: Record<string, string[]> = {};
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return out;
	for (const [name, agents] of Object.entries(parsed as Record<string, unknown>)) {
		if (!Array.isArray(agents)) continue;
		const ids = [...new Set(agents.filter((a): a is string => typeof a === "string" && AGENT_ID.test(a)))].sort();
		if (ids.length) out[name] = ids;
	}
	return out;
}

let agentsWrite: Promise<unknown> = Promise.resolve();
/** Records which agents search a document; an empty list makes it searched by every agent again. */
export function setKnowledgeAgents(dir: string, name: string, agents: string[]): Promise<string[]> {
	const safe = checkKnowledgeName(name);
	return updateAgents(dir, safe, agents, () => {
		if (!existsSync(path.join(dir, safe))) throw new KnowledgeError(`No document named "${name}".`);
		const bad = agents.find((a) => !AGENT_ID.test(a));
		if (bad !== undefined) throw new KnowledgeError(`"${bad}" is not an agent name.`);
	});
}

/** Writes one document's tags, one write at a time; check runs inside the queue, before reading the file. */
function updateAgents(dir: string, safe: string, agents: string[], check: () => void = () => {}): Promise<string[]> {
	const run = agentsWrite.catch(() => undefined).then(async () => {
		check();
		const map = await knowledgeAgents(dir);
		const ids = [...new Set(agents)].sort();
		if (ids.length) map[safe] = ids; else delete map[safe];
		await writeAgents(dir, map);
		return ids;
	});
	agentsWrite = run;
	return run;
}

async function writeAgents(dir: string, map: Record<string, string[]>): Promise<void> {
	const file = path.join(dir, AGENTS_FILE);
	if (!Object.keys(map).length) { await rm(file, { force: true }); return; }
	const sorted = Object.fromEntries(Object.entries(map).sort(([a], [b]) => a.localeCompare(b)));
	const temp = `${file}.${process.pid}.tmp`;
	await writeFile(temp, `${JSON.stringify(sorted, null, "\t")}\n`, "utf8");
	await rename(temp, file);
}

/** Whether an agent searches a document: untagged documents are for every agent, and no agent means no filter. */
export const docForAgent = (doc: Pick<KnowledgeDoc, "agents">, agent?: string) => !agent || !doc.agents.length || doc.agents.includes(agent);

export async function listKnowledge(dir: string): Promise<KnowledgeDoc[]> {
	let names: string[];
	try { names = await readdir(dir); } catch { return []; }
	const tags = await knowledgeAgents(dir);
	const docs: KnowledgeDoc[] = [];
	for (const name of names.filter((n) => !n.startsWith(".") && allowedExtension(n)).sort((a, b) => a.localeCompare(b))) {
		const file = path.join(dir, name);
		const info = await stat(file).catch(() => undefined);
		if (!info?.isFile()) continue;
		const text = isPdf(name) ? (await pdfPages(file).catch(() => [])).find(Boolean) ?? "" : await readFile(file, "utf8").catch(() => "");
		docs.push({ name, bytes: info.size, modified: info.mtime.toISOString(), preview: previewOf(text), agents: tags[name] ?? [] });
	}
	return docs;
}

export async function readKnowledge(dir: string, name: string): Promise<string> {
	const file = path.join(dir, checkKnowledgeName(name));
	if (!existsSync(file)) throw new KnowledgeError(`No document named "${name}".`);
	if (isPdf(file)) return (await pdfPages(file)).map((page, i) => `## p.${i + 1}\n\n${page}`).join("\n\n");
	try { return await readFile(file, "utf8"); } catch { throw new KnowledgeError(`No document named "${name}".`); }
}

export async function saveKnowledge(dir: string, name: string, text: string): Promise<KnowledgeDoc> {
	const safe = checkKnowledgeName(name);
	if (isPdf(safe)) throw new KnowledgeError(`"${safe}" is a PDF. Upload the PDF file; its text cannot be edited here.`);
	if (Buffer.byteLength(text, "utf8") > KNOWLEDGE_MAX_BYTES) throw new KnowledgeError(`"${safe}" is larger than 1 MB. Split it into smaller documents.`);
	if (text.includes("\u0000")) throw new KnowledgeError(`"${safe}" is not a text file.`);
	await mkdir(dir, { recursive: true });
	await writeFile(path.join(dir, safe), text, "utf8");
	return (await listKnowledge(dir)).find((doc) => doc.name === safe)!;
}

/** Saves an uploaded PDF after checking that it is a PDF with text to search. */
export async function saveKnowledgePdf(dir: string, name: string, bytes: Buffer): Promise<KnowledgeDoc> {
	const safe = checkKnowledgeName(name);
	if (!isPdf(safe)) throw new KnowledgeError(`"${safe}" is not a PDF.`);
	if (bytes.length > KNOWLEDGE_PDF_MAX_BYTES) throw new KnowledgeError(`"${safe}" is larger than 20 MB. Split it into smaller documents.`);
	if (bytes.subarray(0, 5).toString("latin1") !== "%PDF-") throw new KnowledgeError(`"${safe}" is not a PDF.`);
	await mkdir(dir, { recursive: true });
	const temp = path.join(dir, `.upload-${process.pid}-${Date.now()}.pdf`);
	await writeFile(temp, bytes);
	try {
		const pages = await pdfPages(temp).catch(() => { throw new KnowledgeError(`"${safe}" could not be read as a PDF.`); });
		if (!pages.some((page) => page.trim())) throw new KnowledgeError(`"${safe}" has no text to search. It may be scanned images.`);
		await rm(path.join(dir, safe), { force: true });
		await cp(temp, path.join(dir, safe));
	} finally {
		pdfCache.delete(temp);
		await rm(temp, { force: true });
	}
	return (await listKnowledge(dir)).find((doc) => doc.name === safe)!;
}

export async function deleteKnowledge(dir: string, name: string): Promise<void> {
	const file = path.join(dir, checkKnowledgeName(name));
	if (!existsSync(file)) throw new KnowledgeError(`No document named "${name}".`);
	await rm(file);
	if ((await knowledgeAgents(dir))[path.basename(file)]) await updateAgents(dir, path.basename(file), []);
}

/** Common English words that carry no topic; matching them would rank every passage. */
const STOP_WORDS = new Set("a an and are as at be by can do does for from how i in is it me my of on or should so that the this to we what when where which who why will with you your".split(" "));

const CJK = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uff66-\uff9f]/;

/** Words and identifiers (system_ila also gives system and ila), lower-cased; CJK runs as overlapping character pairs. */
export function knowledgeTokens(text: string): string[] {
	const tokens: string[] = [];
	for (const run of text.toLowerCase().match(/[a-z0-9_]+|[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uff66-\uff9f]+/g) ?? []) {
		if (CJK.test(run[0]!)) {
			if (run.length === 1) tokens.push(run);
			for (let i = 0; i + 1 < run.length; i++) tokens.push(run.slice(i, i + 2));
			continue;
		}
		if ((run.length > 1 || /\d/.test(run)) && !STOP_WORDS.has(run)) tokens.push(run);
		if (run.includes("_")) for (const part of run.split("_")) if (part.length > 1) tokens.push(part);
	}
	return tokens;
}

interface Passage { name: string; heading: string; text: string; tokens: string[] }

/** Splits a document at Markdown headings, then packs paragraphs into passages of about PASSAGE_CHARS characters. */
function passagesOf(name: string, text: string): Passage[] {
	const passages: Passage[] = [];
	let heading = "";
	let buffer: string[] = [];
	const flush = () => {
		const body = buffer.join("\n").trim();
		if (body) passages.push({ name, heading, text: body, tokens: knowledgeTokens(`${name} ${heading} ${body}`) });
		buffer = [];
	};
	for (const block of text.replace(/\r\n/g, "\n").split(/\n\s*\n/)) {
		const lines = block.split("\n");
		for (const line of lines) {
			const match = /^#{1,6}\s+(.*)$/.exec(line);
			// A short section (a title and its one-line purpose) joins the next one, so a hit carries real content.
			if (match && buffer.join("\n").trim().length >= SHORT_SECTION_CHARS) { flush(); heading = match[1]!.trim(); continue; }
			// Nothing gathered yet (a new document, or a long section was just flushed): the heading starts the next passage.
			if (match && (!heading || !buffer.join("\n").trim())) { heading = match[1]!.trim(); continue; }
			buffer.push(line);
		}
		if (buffer.join("\n").length >= PASSAGE_CHARS) flush();
		else buffer.push("");
	}
	flush();
	return passages;
}

/** One document's passages: Markdown sections for text, and each PDF page (heading p.N) for a PDF. */
export async function documentPassages(dir: string, name: string): Promise<Passage[]> {
	const file = path.join(dir, name);
	if (!isPdf(name)) return passagesOf(name, await readFile(file, "utf8").catch(() => ""));
	const pages = await pdfPages(file).catch(() => [] as string[]);
	return pages.flatMap((page, i) => passagesOf(name, page).map((p) => {
		const heading = p.heading ? `p.${i + 1} ${p.heading}` : `p.${i + 1}`;
		return { ...p, heading, tokens: knowledgeTokens(`${name} ${heading} ${p.text}`) };
	}));
}

async function libraryDocs(dir: string) {
	const docs: { name: string; mtimeMs: number; size: number }[] = [];
	for (const doc of await listKnowledge(dir)) {
		const info = await stat(path.join(dir, doc.name)).catch(() => undefined);
		if (info) docs.push({ name: doc.name, mtimeMs: info.mtimeMs, size: info.size });
	}
	return docs;
}

/** Embeds new and changed documents for the chosen model (see embeddings.ts). */
export function embedKnowledge(dir: string, setup: EmbedSetup, fetchFn: typeof fetch = fetch): Promise<EmbedStatus> {
	return syncEmbeddings(dir, setup, () => libraryDocs(dir), (name) => documentPassages(dir, name), fetchFn);
}

export async function knowledgeEmbedStatus(dir: string, setup: EmbedSetup): Promise<EmbedStatus> {
	return embeddingStatus(dir, setup, await libraryDocs(dir));
}

/** The best passages for a question across all library documents, best first; nothing when no word matches. */
export async function searchKnowledge(dir: string, query: string, limit = 5, agent?: string): Promise<KnowledgeHit[]> {
	return (await searchKnowledgeDetailed(dir, query, limit, { agent })).hits;
}

function hitOf(p: Passage, score: number): KnowledgeHit {
	return {
		name: p.name,
		heading: p.heading,
		text: p.text.length > HIT_CHARS ? `${p.text.slice(0, HIT_CHARS - 1)}…` : p.text,
		score: Math.round(score * 10_000) / 10_000,
	};
}

/**
 * Keyword search, fused with the embedding ranking when a model is chosen (as rag.py does). If the embedding server
 * cannot answer, the keyword hits are returned with a note, so a search never fails because of embeddings.
 */
export async function searchKnowledgeDetailed(dir: string, query: string, limit = 5, options: { embed?: EmbedSetup; fetchFn?: typeof fetch; agent?: string } = {}): Promise<KnowledgeSearch> {
	const queryTokens = [...new Set(knowledgeTokens(query))];
	if (!query.trim()) return { hits: [], mode: "keyword" };
	const passages: Passage[] = [];
	// Documents tagged for other agents are left out; their vectors are dropped below because their passages are not here.
	for (const doc of await listKnowledge(dir)) if (docForAgent(doc, options.agent)) passages.push(...await documentPassages(dir, doc.name));
	if (passages.length === 0) return { hits: [], mode: "keyword" };
	const keyword = bm25(passages, queryTokens);
	const top = (ranked: { p: Passage; score: number }[]) => withSteps(ranked, passages).slice(0, limit).map(({ p, score }) => hitOf(p, score));
	if (!options.embed) return { hits: top(keyword), mode: "keyword" };
	let dense: string[] | undefined;
	try {
		dense = await denseRanking(dir, options.embed, query, options.fetchFn ?? fetch);
		if (!dense) return { hits: top(keyword), mode: "keyword", note: `No document is embedded with ${options.embed.model} yet.` };
	} catch (error) {
		return { hits: top(keyword), mode: "keyword", note: error instanceof Error ? error.message : String(error) };
	}
	const idOf = (p: Passage) => `${p.name}\u0000${passageKey(p)}`;
	const byId = new Map(passages.map((p) => [idOf(p), p]));
	const fused = fuseRankings([keyword.slice(0, 10).map(({ p }) => idOf(p)), dense.filter((id) => byId.has(id))]);
	const hits = top([...fused.entries()].sort((x, y) => y[1] - x[1]).map(([id, score]) => ({ p: byId.get(id)!, score })));
	return { hits, mode: "hybrid" };
}

const STEPS_HEADING = /^(?:steps\b|how to\b|手順)/i;

/**
 * A guide's opening ("Use this when …") often matches a question best while its steps, written in other words, rank
 * too low to be returned. When a document's first passage is a hit, its best-matching steps section follows it,
 * in place of the lowest hits.
 */
function withSteps(ranked: { p: Passage; score: number }[], passages: Passage[]): { p: Passage; score: number }[] {
	const out: { p: Passage; score: number }[] = [];
	const seen = new Set<Passage>();
	const add = (p: Passage, score: number) => { if (!seen.has(p)) { seen.add(p); out.push({ p, score }); } };
	for (const { p, score } of ranked) {
		add(p, score);
		const doc = passages.filter((q) => q.name === p.name);
		if (doc[0] !== p) continue;
		// One steps section: the one that matches the question best, else the first.
		const steps = doc.filter((q) => STEPS_HEADING.test(q.heading));
		const rank = (q: Passage) => { const i = ranked.findIndex((r) => r.p === q); return i < 0 ? Infinity : i; };
		const best = steps.sort((x, y) => rank(x) - rank(y))[0];
		if (best) add(best, score);
	}
	return out;
}

function bm25(passages: Passage[], queryTokens: string[]): { p: Passage; score: number }[] {
	if (queryTokens.length === 0) return [];
	const avg = passages.reduce((sum, p) => sum + p.tokens.length, 0) / passages.length || 1;
	const df = new Map<string, number>();
	for (const p of passages) for (const token of new Set(p.tokens)) df.set(token, (df.get(token) ?? 0) + 1);
	const k1 = 1.2, b = 0.75;
	const scored = passages.map((p) => {
		const tf = new Map<string, number>();
		for (const token of p.tokens) tf.set(token, (tf.get(token) ?? 0) + 1);
		let score = 0;
		for (const token of queryTokens) {
			const f = tf.get(token);
			if (!f) continue;
			const n = df.get(token) ?? 0;
			const idf = Math.log(1 + (passages.length - n + 0.5) / (n + 0.5));
			score += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * p.tokens.length / avg));
		}
		return { p, score };
	}).filter((entry) => entry.score > 0).sort((x, y) => y.score - x.score);
	return scored;
}
