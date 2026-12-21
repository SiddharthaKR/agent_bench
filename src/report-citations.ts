// A written report may cite a path and line only from this turn's evidence: a read that showed those lines, a search hit
// on them, or the user's own excerpt in the request. It may not call a workspace file missing when the file exists.
// Live RFSoC board check, 2026-12-21: qwen3-8b cited line ranges it never read and reported README.md missing after a read
// under the wrong folder. This judges provenance only, never whether a cited fact is true.
import * as fs from "node:fs";
import * as path from "node:path";
import type { SessionEvent } from "./shared/api.ts";
import { UNCERTAIN } from "./bench-evidence.ts";

type Step = Extract<SessionEvent, { type: "step" }>;
export interface CitationProblem { cite: string; reason: string }

const DOCUMENT = /\.(?:md|markdown|txt|rst|adoc)$/i;
const PATH = String.raw`[A-Za-z0-9_\-./\\]*[A-Za-z0-9_\-]\.[A-Za-z][A-Za-z0-9]{0,5}`;
/** path:12, path:12-20, path lines 12-20, path, line 12, path の 12-20 行目. */
const CITE = new RegExp(String.raw`(${PATH}):(\d+)(?:\s*[-–]\s*(\d+))?|(${PATH})\x60?\s*(?:,\s*|\(\s*)?lines?\s+(\d+)(?:\s*[-–]\s*(\d+))?|(${PATH})\x60?\s*の\s*(\d+)(?:\s*[-–〜~]\s*(\d+))?\s*行目?`, "g");
const MISSING = /\b(?:is|was|are|were)\s+(?:missing|not\s+found|absent|not\s+present)\b|\b(?:does|do)\s*(?:not|n't)\s+exist\b|\b(?:could|can)\s*(?:not|n't)\s+be\s+found\b|見つかりません|見つからない|存在しません|存在しない/i;
const PATH_TOKEN = new RegExp(PATH, "g");
const READ_REQUEST = /\b(?:read|read_file|search|search_code|open|check|inspect|look\s+at)\b|読んで|読み|読む|検索|開いて|確認して/i;

interface Cite { cite: string; file: string; from: number; to: number }

function citesIn(text: string): Cite[] {
	const out: Cite[] = [];
	for (const m of text.matchAll(CITE)) {
		const file = m[1] ?? m[4] ?? m[7]!;
		const from = Number(m[2] ?? m[5] ?? m[8]);
		const to = Number(m[3] ?? m[6] ?? m[9] ?? from);
		out.push({ cite: m[0].replace(/\x60/g, "").trim(), file, from: Math.min(from, to), to: Math.max(from, to) });
	}
	return out;
}

const norm = (p: string) => p.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
/** The same file when one path is the other or ends with it at a folder boundary. */
const samePath = (a: string, b: string) => { const x = norm(a), y = norm(b); return x === y || x.endsWith(`/${y}`) || y.endsWith(`/${x}`); };

/** Lines this turn showed, per file: read_file ranges and search_code hit lines. */
function seenLines(steps: Step[]): { file: string; lines: Set<number> }[] {
	const seen: { file: string; lines: Set<number> }[] = [];
	const add = (file: string, lines: number[]) => {
		let entry = seen.find((s) => norm(s.file) === norm(file));
		if (!entry) seen.push(entry = { file, lines: new Set() });
		for (const line of lines) entry.lines.add(line);
	};
	for (const s of steps) {
		if (s.status !== "ok") continue;
		const result = String(s.result ?? "");
		if (s.tool === "read_file") {
			const header = /^(.+), lines (\d+)-(\d+) of \d+/.exec(result);
			if (header) add(header[1]!, Array.from({ length: Number(header[3]) - Number(header[2]) + 1 }, (_, i) => Number(header[2]) + i));
		} else if (s.tool === "search_code") {
			for (const hit of result.matchAll(/^(.+?):(\d+):/gm)) add(hit[1]!, [Number(hit[2])]);
		}
	}
	return seen;
}

const covered = (cite: Cite, seen: { file: string; lines: Set<number> }[]) =>
	seen.some((s) => samePath(s.file, cite.file) && Array.from({ length: cite.to - cite.from + 1 }, (_, i) => cite.from + i).every((line) => s.lines.has(line)));

/** Problems with a document about to be written: unsupported line citations, and existing files called missing. */
export function reportCitationProblems(input: { path: string; content: string; steps: Step[]; prompt: string; workspace: string }): CitationProblem[] {
	if (!DOCUMENT.test(input.path)) return [];
	const prose = input.content.replace(/(```|~~~)[\s\S]*?\1/g, " ");
	const seen = seenLines(input.steps);
	// A citation the user quoted is evidence; one the user asks to read or search is not (Codex REPORT.md: "use read_file on README.md lines 1-8").
	const supplied = input.prompt.split(/(?<=[.!?])\s+|(?<=[。！？])|\n+/).filter((sentence) => !READ_REQUEST.test(sentence)).flatMap(citesIn);
	const problems: CitationProblem[] = [];
	for (const cite of citesIn(prose)) {
		if (covered(cite, seen)) continue;
		if (supplied.some((s) => samePath(s.file, cite.file) && s.from <= cite.from && cite.to <= s.to)) continue;
		if (problems.some((p) => p.cite === cite.cite)) continue;
		problems.push({ cite: cite.cite, reason: "those lines were not read, searched or quoted by the user in this turn" });
	}
	for (const sentence of prose.split(/(?<=[.!?。])\s+|\n+/)) {
		if (!MISSING.test(sentence)) continue;
		for (const token of sentence.match(PATH_TOKEN) ?? []) {
			const rel = token.replace(/\\/g, "/").replace(/^\.\//, "");
			if (problems.some((p) => p.cite === rel)) continue;
			const full = path.resolve(input.workspace, rel);
			if (!full.startsWith(path.resolve(input.workspace)) || !fs.existsSync(full) || !fs.statSync(full).isFile()) continue;
			problems.push({ cite: rel, reason: `it exists at ${rel}` });
		}
	}
	// A statement about a workspace file needs that file in this turn's evidence: a read, a search hit or a map line, or a
	// line citation in the user's request. Saying the file is unverified is honest (live reruns wrote with no reads).
	const evidenced = (rel: string) => input.steps.some((s) => s.status === "ok" && (s.tool === "read_file" || s.tool === "search_code" || s.tool === "repo_map")
		&& (samePath(String(s.target ?? ""), rel) && s.tool === "read_file" || String(s.result ?? "").replace(/\\/g, "/").toLowerCase().includes(norm(rel))))
		|| supplied.some((s) => samePath(s.file, rel));
	const requestPaths = (input.prompt.match(PATH_TOKEN) ?? []).map((p) => p.replace(/\\/g, "/"));
	const resolve = (token: string): string | undefined => {
		const rel = token.replace(/\\/g, "/").replace(/^\.\//, "");
		const isFile = (r: string) => { const full = path.resolve(input.workspace, r); return full.startsWith(path.resolve(input.workspace)) && fs.existsSync(full) && fs.statSync(full).isFile(); };
		if (isFile(rel)) return rel;
		return requestPaths.find((p) => p.toLowerCase().endsWith(`/${rel.toLowerCase()}`) && isFile(p));
	};
	for (const sentence of prose.split(/(?<=[.!?。])\s+|\n+/)) {
		if (UNCERTAIN.test(sentence) || MISSING.test(sentence)) continue;
		for (const token of sentence.match(PATH_TOKEN) ?? []) {
			const rel = resolve(token);
			if (!rel || evidenced(rel) || problems.some((p) => samePath(p.cite.replace(/(?::\d.*|\s+lines?\s.*|\s*の\s*\d.*)$/, ""), rel))) continue;
			problems.push({ cite: rel, reason: "this turn did not read, search or map it" });
		}
	}
	return problems;
}

/** The refusal the model reads: what was wrong and how to fix it. Nothing was written. */
export function reportCitationRefusal(file: string, problems: CitationProblem[], ja: boolean): string {
	const list = problems.map((p) => `${p.cite} (${p.reason})`).join("; ");
	return ja
		? `${file} は書き込みませんでした。このレポートには、このターンの根拠がない参照があります: ${list}。read_file でその行を読んでから引用するか、行番号を外して未確認と書いてください。存在するファイルを「見つからない」と書かないでください。`
		: `Nothing was written to ${file}. This report cites what this turn has no evidence for: ${list}. Read those lines with read_file before citing them, or drop the line numbers and mark the item unverified. Do not call a file missing when it exists.`;
}
