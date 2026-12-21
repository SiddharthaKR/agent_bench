// Project-overview controller for the FPGA Agent: recognizes broad "explain this project" requests,
// guides the model toward authored sources, replaces redundant rereads and decides when to stop.
// Pure and per-instance; the session wires it in, runs the auto map and asks for the final answer.

import { inGeneratedDir } from "./tools/paths.ts";

export type ReadRevision = { path: string; sha256: string };

type Range = [number, number];
/** `changedAt` is the call number at which this path's bytes last changed (0 if never seen to change). */
type ReadEntry = { sha256: string; ranges: Range[]; changedAt: number };
/** A repo_map line reduced to identifiers. `at` is the call number of the map that produced it. */
type Lead = { path: string; name: string; children: string[]; at: number };

const MAX_REQUEST_CHARS = 400;
const MAX_TRACKED_PATHS = 64;
const MAX_RANGES_PER_PATH = 32;
const MAX_LEADS = 5;
const MAX_STORED_LEADS = MAX_LEADS * 4;
const MAX_CHILDREN = 6;
const MAX_NAME_CHARS = 40;
const MAX_LISTED_PATHS = 12;
const MAX_MAP_LINES = 400;
const MAX_PATH_CHARS = 160;
const DUPLICATE_LIMIT = 3;
const ERROR_LIMIT = 3;
const INITIAL_CALLS = 12;
const WINDOW = 6;
const MIN_FILES = 3;
const MIN_ADDITIONAL_LINES = 20;
const SOURCE = /(?:\.(?:svh?|vh?|vhdl?|xdc|bd|tcl|xpr|xci|c|h|cc|cpp|hpp|py)|(?:^|\/)readme(?:\.md|\.rst|\.txt)?)$/i;

const LEAD_EXT = /\.(v|sv|vh|svh|vhd|vhdl|xdc|bd|tcl|xpr|c|h|cc|cpp|hpp|py)$/i;

// --- request recognition ---------------------------------------------------

const QUOTED = /```|`|"[^"\n]{2,}"|“[^”]{2,}”|「|『/;
const PATH_LIKE = /[\w\-]+[\/\\][\w\-.\/\\]+|\b[\w\-]+\.(v|sv|vh|svh|vhd|vhdl|xdc|bd|tcl|xpr|xci|c|h|cpp|py|ts|js|md|txt|json)\b/i;
const IDENTIFIER_LIKE = /\b[A-Za-z][A-Za-z0-9]*_[A-Za-z0-9_]+\b|\b[a-z]+[A-Z][A-Za-z0-9]*\b/;

const EN_ACTION =
	/\b(fix|edit|change|modify|add|remove|delete|rename|refactor|implement|write|create|generate|run|build|synthesi[sz]e|simulate|lint|test|testbench|check|verify|compile|debug|update|replace|patch|port|optimi[sz]e|improve|tune)\b/i;
const JA_ACTION = /修正|直し|直して|編集|変更|追加|削除|実装|作成|生成|書い|書き|実行|ビルド|合成|シミュレ|テスト|検証|確認|チェック|コンパイル|デバッグ|更新|置き換|置換|最適化|改善|改良|高速化|チューニング/;
const EN_TARGETED = /\b(where|why|line\s*\d+|lines?\s+\d+|signals?|bugs?|errors?|warnings?|timing|fails?|failing)\b/i;
const JA_TARGETED = /どこ|なぜ|何故|行目|信号|エラー|警告|バグ|タイミング|失敗/;

// "don't edit anything", "without making changes", "編集せずに": read-only qualifiers, removed before the action check.
const EN_NEGATED =
	/\b(?:don['’]?t|do\s+not|without|never|no\s+need\s+to)\s+(?:mak(?:e|ing)\s+(?:any\s+)?(?:changes|edits|modifications)|(?:edit|chang|modif|alter|touch|writ|delet|remov|run|build)\w*(?:\s+(?:anything|any\s+files?|the\s+(?:code|files?)|files?|code|it))?)\b|\bno\s+(?:changes|edits|modifications)\b|\bread[-\s]only\b/gi;
const JA_NEGATED = /(?:編集|変更|修正|書き換え|実行|ビルド)(?:を加え|は|も)?(?:せずに|せず|しないで(?:ください)?|しないように|なしで|ずに)/g;

// The whole project must be the object of the cue: "explain this project", not "explain the FIFO in this project".
const DET = String.raw`(?:(?:an?|the|this|that|our|my|your|whole|entire|overall|current|full|high[-\s]level)\s+)*`;
const SUBJ = String.raw`(?:project|codebase|code\s*base|repo|repository|workspace|design|system)`;
const ASPECT = String.raw`(?:overview|architecture|structure|layout|organi[sz]ation|big\s+picture|summary|purpose|tour)`;
const OBJ = String.raw`${DET}(?:${ASPECT}\s+(?:of|for)\s+${DET})?${SUBJ}\b`;
// What may follow the object: end of clause or a harmless continuation, never another noun or "'s".
const END = String.raw`(?=\s*(?:$|[?.!,;:)]|(?:and|but|please|for|to|in|with|without|here|now|briefly|overall|first|works?|do|does|about|so|then|again|quickly|simply|plainly)\b))`;
const EN_OVERVIEW = [
	String.raw`\b(?:understand(?:ing)?|explain|describe|summari[sz]e|walk\s+(?:me\s+)?through|tell\s+me\s+about|introduce)\s+${OBJ}${END}`,
	String.raw`\b${ASPECT}\s+(?:of|for)\s+${OBJ}${END}`,
	String.raw`\b${SUBJ}(?:['’]s)?\s+${ASPECT}\b${END}`,
	String.raw`\bwhat(?:\s+(?:does|is)|['’]s)\s+${OBJ}${END}`,
	String.raw`\bhow\s+(?:is|are|does)\s+${OBJ}\s+(?:structured|organi[sz]ed|laid\s+out|put\s+together|architected|set\s+up|work|fit\s+together)\b${END}`,
].map((s) => new RegExp(s, "i"));
const JA_OVERVIEW =
	/(?:プロジェクト|リポジトリ|コードベース|設計|デザイン|システム|ワークスペース)(?:全体)?(?:の(?:全体像|全体|概要|構成|構造|アーキテクチャ|仕組み|目的|役割))?(?:について|に関して|を|が|は|の)?[\s、]*(?:全体像|概要|構成|構造|アーキテクチャ|理解|説明|把握|まとめ|要約|教えて|どういう|どんな|何をする)/;

/** True for a broad, self-contained request to understand or explain the whole project. */
export function isProjectOverview(request: string): boolean {
	if (typeof request !== "string") return false;
	const raw = request.trim();
	if (!raw || raw.length > MAX_REQUEST_CHARS) return false;
	if (raw.split(/\r?\n/).length > 2) return false;
	if (QUOTED.test(raw) || PATH_LIKE.test(raw) || IDENTIFIER_LIKE.test(raw)) return false;
	const text = raw.replace(EN_NEGATED, " ").replace(JA_NEGATED, " ");
	if (EN_ACTION.test(text) || JA_ACTION.test(text)) return false;
	if (EN_TARGETED.test(text) || JA_TARGETED.test(text)) return false;
	return EN_OVERVIEW.some((re) => re.test(text)) || JA_OVERVIEW.test(text);
}

// --- helpers -----------------------------------------------------------------

function cleanPath(p: string): string {
	const s = p.replace(/[\u0000-\u001f\u007f`]/g, "");
	return s.length > MAX_PATH_CHARS ? `${s.slice(0, MAX_PATH_CHARS - 1)}…` : s;
}

function shownRange(path: string, text: string): Range | undefined {
	const first = text.split("\n", 1)[0] ?? "";
	if (first.trim() === `${path} is empty (0 lines).`) return [0, 0];
	const prefix = `${path}, lines `;
	if (!first.startsWith(prefix)) return undefined;
	const m = /^(\d+)-(\d+) of \d+\s*$/.exec(first.slice(prefix.length));
	if (!m) return undefined;
	const from = Number(m[1]);
	const to = Number(m[2]);
	if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from > to) return undefined;
	return [from, to];
}

function covered(ranges: readonly Range[], r: Range): boolean {
	return ranges.some((c) => c[0] <= r[0] && r[1] <= c[1]);
}

/** Insert and merge overlapping or adjacent ranges, keeping them sorted. */
function merged(ranges: readonly Range[], r: Range): Range[] {
	const all = [...ranges, r].sort((a, b) => a[0] - b[0]);
	const out: Range[] = [];
	for (const c of all) {
		const last = out[out.length - 1];
		if (last && c[0] <= last[1] + 1) last[1] = Math.max(last[1], c[1]);
		else out.push([c[0], c[1]]);
	}
	return out.slice(0, MAX_RANGES_PER_PATH);
}

function formatRanges(ranges: readonly Range[], ja: boolean): string {
	if (ranges.length === 1 && ranges[0]![1] === 0) return ja ? "空のファイル" : "empty file";
	const list = ranges.map((r) => `${r[0]}-${r[1]}`).join(", ");
	return ja ? `${list} 行目` : `lines ${list}`;
}

// repo_map summaries, matched whole so nothing but identifiers can pass through:
// HDL "top(clk, rst) -> fifo, uart_tx; other(a)", Tcl "comment | procs: a, b", Python/C "class A, f, g".
const ID = String.raw`[A-Za-z_]\w*`;
const IDS = String.raw`${ID}(?:, ${ID})*`;
const HDL_UNIT = new RegExp(String.raw`^(${ID})\((?:${IDS})?\)(?: -> (${IDS}))?$`);
const TCL_PROCS = /^procs: ([A-Za-z0-9_:.-]+)(?:, [A-Za-z0-9_:.-]+)*$/;
const NAME_LIST = new RegExp(String.raw`^(?:class )?(${ID})(?:, (?:class )?${ID})*$`);

/** Identifiers from a map summary: the first unit with instances, else the first name; nothing if any part is unclean. */
function parseSummary(path: string, summary: string): { name: string; children: string[] } {
	const none = { name: "", children: [] };
	if (!summary) return none;
	if (/\.tcl$/i.test(path)) return { name: TCL_PROCS.exec(summary.split(" | ").at(-1) ?? "")?.[1] ?? "", children: [] };
	const units = summary.split("; ").map((u) => HDL_UNIT.exec(u));
	if (units.every((u) => u)) {
		const pick = units.find((u) => u![2]) ?? units[0]!;
		return { name: pick[1]!, children: pick[2] ? pick[2].split(", ") : [] };
	}
	const name = NAME_LIST.exec(summary)?.[1];
	return name ? { name, children: [] } : none;
}

function leadFrom(line: string, at: number): Lead | undefined {
	if (!line || /^[\s…]/.test(line)) return undefined;
	const sep = line.indexOf(": ");
	const path = (sep >= 0 ? line.slice(0, sep) : line).trim();
	if (!path || path.length > 300 || !LEAD_EXT.test(path) || inGeneratedDir(path)) return undefined;
	const parsed = parseSummary(path, sep >= 0 ? line.slice(sep + 2) : "");
	return { path: cleanPath(path), name: parsed.name.slice(0, MAX_NAME_CHARS), children: parsed.children, at };
}

function formatLead(l: Lead): string {
	if (!l.name) return `- ${l.path}`;
	if (l.children.length === 0) return `- ${l.path}: ${l.name}`;
	const kids = l.children.slice(0, MAX_CHILDREN).map((c) => c.slice(0, MAX_NAME_CHARS));
	if (l.children.length > MAX_CHILDREN) kids.push("…");
	return `- ${l.path}: ${l.name} -> ${kids.join(", ")}`;
}

// --- controller --------------------------------------------------------------

export class ProjectOverview {
	private readonly ceiling: number;
	private limit: number;
	private readonly recent = new Set<string>();
	private contextFull = false;
	private readonly ja: boolean;
	private calls = 0;
	private duplicates = 0;
	private consecutiveErrors = 0;
	private failed = 0;
	private readonly reads = new Map<string, ReadEntry>();
	private readonly leads = new Map<string, Lead>();

	constructor(maxCalls: number, ja: boolean) {
		const max = Number.isFinite(maxCalls) ? Math.floor(maxCalls) : INITIAL_CALLS + 1;
		this.ceiling = Math.max(1, max - 1);
		this.limit = Math.min(INITIAL_CALLS, this.ceiling);
		this.ja = ja === true;
	}

	get explorationLimit(): number { return this.limit; }

	/** The session's existing context high-water mark takes precedence over extra exploration. */
	noteContextPressure(): void {
		if (this.calls >= INITIAL_CALLS) this.contextFull = true;
	}

	get finish(): boolean {
		return this.finishReason !== undefined;
	}

	get finishReason(): string | undefined {
		if (this.duplicates >= DUPLICATE_LIMIT) return "repeated unchanged ranges";
		if (this.consecutiveErrors >= ERROR_LIMIT) return "consecutive tool errors";
		if (this.contextFull) return "context pressure";
		if (this.calls >= this.ceiling) return "profile limit";
		if (this.calls >= this.limit) return "insufficient recent source coverage";
		return undefined;
	}

	get guidance(): string {
		if (this.ja) {
			return [
				"プロジェクト概要モード: 実際に読んだ内容に基づいて、このプロジェクトの全体像を説明してください。",
				"作者が書いたソース (HDL .v/.sv/.vhd、ブロックデザイン .bd/.tcl、制約 .xdc、.xpr、README) から読み、.gen、ipshared、hw_handoff 以下の生成物は質問に直接関係する場合だけ読んでください。",
				"シンボルを探すときは search_code (使える場合) を使い、既に読んだ範囲は読み直さないでください。",
				"設計の目的、主要な部分の役割とつながりをまとめ、確認したパス (と行範囲) を示し、確認できなかった点は「不明な点」として分けてください。",
				"このモードではビルド、シミュレーション、合成、チェックを実行しません。それらが成功したとは書かないでください。",
			].join("\n");
		}
		return [
			"Project overview mode: give a grounded overview of this project from what you actually read.",
			"Read authored sources first (HDL .v/.sv/.vhd, block designs .bd/.tcl, constraints .xdc, .xpr, README); skip generated output under .gen, ipshared and hw_handoff unless the request is about it.",
			"Use search_code (if available) to find a symbol instead of reading whole files, and do not reread ranges you have already seen.",
			"Explain what the design does, each main part's role and how they connect; cite the paths (and line ranges) you inspected and list what you could not confirm as unknown.",
			"This mode runs no builds, simulations, synthesis or checks. Do not claim that any of them ran or passed.",
		].join("\n");
	}

	get finalInstruction(): string {
		if (this.ja) {
			return "これまでに読んだ内容だけを使って、今すぐプロジェクトの概要をまとめてください。これ以上ツールを呼び出さないでください。確認したパスを示し、分かっていることと不明な点を分けて書いてください。チェックやビルドを実行したとは書かないでください。";
		}
		return "Summarize the project now, using only what you have already read. Do not call any more tools. Cite the paths you inspected, state what is known and list what remains unknown. Do not claim that any checks or builds ran.";
	}

	/** Record one real tool call. Returns a short replacement result only when the call was redundant. */
	observe(name: string, text: string, ok: boolean, revision?: { path: string; sha256: string }): string | undefined {
		this.calls++;
		// Count all calls in the window, including searches, errors and map calls. Only a
		// successful, non-redundant source read can contribute a path to the renewal.
		const result = this.record(name, text, ok, revision);
		if (this.calls % WINDOW === 0) {
			if (this.calls === this.limit && this.recent.size >= MIN_FILES &&
				this.duplicates < DUPLICATE_LIMIT && this.consecutiveErrors < ERROR_LIMIT && !this.contextFull) {
				this.limit = Math.min(this.ceiling, this.limit + WINDOW);
			}
			this.recent.clear();
		}
		return result;
	}

	private record(name: string, text: string, ok: boolean, revision?: ReadRevision): string | undefined {
		if (!ok) {
			this.consecutiveErrors++;
			this.failed++;
			return undefined;
		}
		this.consecutiveErrors = 0;
		const body = typeof text === "string" ? text : "";
		if (name === "repo_map") {
			this.collectLeads(body);
			return undefined;
		}
		if (name !== "read_file" || !revision || typeof revision.path !== "string" || typeof revision.sha256 !== "string") {
			return undefined;
		}
		const range = shownRange(revision.path, body);
		if (!range) return undefined;

		const entry = this.reads.get(revision.path);
		const source = range[0] > 0 && SOURCE.test(revision.path) && !inGeneratedDir(revision.path);
		if (entry?.sha256 === revision.sha256) {
			if (covered(entry.ranges, range)) {
				this.duplicates++;
				return this.repeatText(revision.path, revision.sha256, range);
			}
			// Ranges are disjoint. A sliding end line must not buy another window.
			const overlap = entry.ranges.reduce((n, [start, end]) =>
				n + Math.max(0, Math.min(end, range[1]) - Math.max(start, range[0]) + 1), 0);
			if (source && range[1] - range[0] + 1 - overlap >= MIN_ADDITIONAL_LINES) this.recent.add(revision.path);
			entry.ranges = merged(entry.ranges, range);
			return undefined;
		}
		// New path, or new bytes for a known path: earlier ranges and older map leads no longer describe it.
		if (entry || this.reads.size < MAX_TRACKED_PATHS) {
			if (source && !entry) this.recent.add(revision.path);
			else this.recent.delete(revision.path);
			this.reads.set(revision.path, { sha256: revision.sha256, ranges: [range], changedAt: entry ? this.calls : 0 });
		}
		return undefined;
	}

	/** Bounded fallback answer built only from paths, ranges and identifier-only map leads; never raw file content. */
	partial(): string {
		const ja = this.ja;
		const out: string[] = [];
		out.push(ja ? "プロジェクト概要 (途中まで。モデルが要約を完了しませんでした)" : "Project overview (partial: the model did not finish its summary).");

		const paths = [...this.reads.keys()];
		if (paths.length === 0) {
			out.push(ja ? "正常に読めたファイルはありません。" : "No files were read successfully.");
		} else {
			out.push(ja ? "確認したファイル:" : "Files inspected:");
			for (const p of paths.slice(0, MAX_LISTED_PATHS)) {
				out.push(`- ${cleanPath(p)} (${formatRanges(this.reads.get(p)!.ranges, ja)})`);
			}
			if (paths.length > MAX_LISTED_PATHS) {
				const more = paths.length - MAX_LISTED_PATHS;
				out.push(ja ? `- 他 ${more} 件` : `- ${more} more`);
			}
		}

		// Structure (top -> children) is shown even for read files; a bare name only for unread ones.
		const leads = [...this.leads.values()]
			.filter((l) => {
				const read = this.reads.get(l.path);
				if (read && read.changedAt > l.at) return false;
				return l.children.length > 0 || !read;
			})
			.slice(0, MAX_LEADS);
		if (leads.length > 0) {
			out.push(ja ? "プロジェクトマップからの手がかり (未検証):" : "Leads from the project map (unverified):");
			for (const l of leads) out.push(formatLead(l));
		}

		if (this.failed > 0) {
			out.push(ja ? `失敗したツール呼び出し: ${this.failed} 件` : `Failed tool calls: ${this.failed}`);
		}
		out.push(
			ja
				? "不明な点: 各ファイルの役割とそれらのつながりは確認できていません。上記のファイルを読んで確かめてください。"
				: "Unknowns: the role of each file and how they connect were not confirmed. Read the files above to confirm.",
		);
		out.push(ja ? "ビルド、シミュレーション、チェックは実行していません。" : "No builds, simulations or checks were run.");
		return out.join("\n");
	}

	/** A newer map replaces the lead for a path it lists again. */
	private collectLeads(text: string): void {
		for (const line of text.split(/\r?\n/, MAX_MAP_LINES)) {
			const lead = leadFrom(line, this.calls);
			if (lead && (this.leads.has(lead.path) || this.leads.size < MAX_STORED_LEADS)) this.leads.set(lead.path, lead);
		}
	}

	private repeatText(path: string, sha256: string, range: Range): string {
		const p = cleanPath(path);
		const where = formatRanges([range], this.ja);
		const rev = sha256.slice(0, 12);
		if (this.ja) {
			return `読み直しは省略しました: ${p} (${where}) は既に読んだ範囲で、内容も変わっていません (sha256 ${rev})。既に見た内容を使い、別のファイルか範囲を読むか、概要をまとめてください。`;
		}
		return `Skipped reread: ${p} (${where}) is already covered by an earlier read of the same bytes (sha256 ${rev}). Use what you already saw, read a different file or range, or finish the overview.`;
	}
}
