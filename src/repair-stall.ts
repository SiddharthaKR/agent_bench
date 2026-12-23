/**
 * REL3-A6 D3 (configuration E): notices a repair attempt that is stuck making no progress and says, once, how to
 * recover, using only paths and compiler lines the run already produced. Two cases:
 * - edit_text failing the same way (malformed ======= separator, or old text not found) on one path with no
 *   successful edit of it: a cue at the 2nd failure, a truthful stop at the 3rd;
 * - run_sim failing to compile on a named port mismatch with byte-identical input files: a cue at the 2nd,
 *   then a rerun of the same bytes is not run (nothing is reported as a verdict); a 2nd such refusal stops.
 * Any fresh input (another file list, changed bytes, a successful write anywhere, another tool) resets the count.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { editTexts } from "./tools/edit_text.ts";
import { resolveInWorkspace } from "./tools/paths.ts";

export const STALL_EDIT_LIMIT = 3;
export const STALL_SIM_CUE_AT = 2;

type EditKind = "separator" | "not_found";
const PORT_MISMATCH = /\bis not a port of\b|PINNOTFOUND|\bPin not found\b|does not have (?:a )?port|has no port named/i;
const MAX_INPUT_FILES = 8;
const MAX_INPUT_BYTES = 1024 * 1024;
/** Tools that cannot change workspace files, so they never make a failing compile input fresh. */
const NO_WRITE = new Set(["read_file", "search_code", "repo_map", "compile", "run_sim", "lint", "trace_drivers", "use_skill", "update_notes", "invalid_call"]);

export interface StallNote { text?: string; stop?: string }

function editKind(text: string): EditKind | undefined {
	if (text.startsWith("edit_text needs the text to find")) return "separator";
	if (text.startsWith("old_text was not found in ")) return "not_found";
	return undefined;
}

export class RepairStall {
	private readonly edits = new Map<string, number>();
	private sim?: { key: string; count: number; evidence: string[]; refused: number };

	private readonly workspace: string;
	private readonly tools: ReadonlySet<string>;
	private readonly ja: boolean;

	constructor(workspace: string, tools: ReadonlySet<string>, ja: boolean) {
		this.workspace = workspace;
		this.tools = tools;
		this.ja = ja;
	}

	/** Before a run_sim: refuse to rerun byte-identical input that already failed on the same port mismatch after the cue. */
	beforeSim(files: unknown): StallNote | undefined {
		if (!this.sim || this.sim.count < STALL_SIM_CUE_AT) return undefined;
		const key = this.inputKey(files);
		if (key === undefined || key !== this.sim.key) return undefined;
		this.sim.refused++;
		const head = this.ja
			? `run_sim は実行していません: ${String(files)} の内容は、同じポート不一致でコンパイルに ${this.sim.count} 回失敗した入力とバイト単位で同一です。これは検証結果ではありません。`
			: `run_sim was not run: ${String(files)} is byte-identical to the input that failed to compile ${this.sim.count} times on the same port mismatch. This is not a verification result.`;
		if (this.sim.refused >= 2) return { stop: this.ja ? `停止: ${head} 変更がないまま再実行が繰り返されたため、この試行を終了しました。` : `Stopped: ${head} The unchanged rerun was repeated, so this attempt ended.` };
		return { text: `${head}\n${this.portCue(this.sim.evidence)}` };
	}

	/** After any tool result. Returns text to append and/or a stop message. */
	after(name: string, args: Record<string, unknown>, ok: boolean, text: string, simStatus?: string): StallNote | undefined {
		const editFamily = name === "write_file" || name === "replace_lines" || name === "edit_text";
		if (editFamily && ok) {
			const rel = this.pathKey(args.path);
			for (const key of [...this.edits.keys()]) if (key.startsWith(`${rel}\n`)) this.edits.delete(key);
		}
		if (name === "run_sim") return this.afterSim(args.files, ok, text, simStatus);
		// A failed edit changes nothing; any other tool that may write makes the next compile input fresh.
		if (!(editFamily && !ok) && !NO_WRITE.has(name)) this.sim = undefined;
		if (name !== "edit_text" || ok) return undefined;
		const kind = editKind(text);
		const rel = this.pathKey(args.path);
		if (!kind || rel === undefined) return undefined;
		const file = this.readText(rel);
		if (file === undefined) return undefined;
		const key = `${rel}\n${kind}`;
		const count = (this.edits.get(key) ?? 0) + 1;
		this.edits.set(key, count);
		const what = this.ja
			? (kind === "separator" ? "======= 区切り行がありません" : "old_text が見つかりません")
			: (kind === "separator" ? "the ======= separator line was missing" : "the old text was not found");
		if (count >= STALL_EDIT_LIMIT) {
			return { stop: this.ja
				? `停止: ${rel} への edit_text が成功した編集なしで ${count} 回同じ理由で失敗しました (${what})。この試行を終了しました。これらの編集でファイルは変更されていません。`
				: `Stopped: edit_text on ${rel} failed ${count} times the same way (${what}) with no successful edit, so this attempt ended. These edits changed nothing.` };
		}
		if (count === STALL_EDIT_LIMIT - 1) return { text: this.editCue(rel, file, args, count, what) };
		return undefined;
	}

	private afterSim(files: unknown, ok: boolean, text: string, status?: string): StallNote | undefined {
		const evidence = !ok && status === "compile-error" ? text.split("\n").filter((line) => PORT_MISMATCH.test(line)).map((line) => line.trim().slice(0, 200)).slice(0, 3) : [];
		const key = evidence.length ? this.inputKey(files) : undefined;
		if (key === undefined) { this.sim = undefined; return undefined; }
		if (this.sim?.key === key && this.sim.evidence.join("\n") === evidence.join("\n")) this.sim.count++;
		else this.sim = { key, count: 1, evidence, refused: 0 };
		if (this.sim.count !== STALL_SIM_CUE_AT) return undefined;
		return { text: (this.ja
			? `同じファイル内容で run_sim が ${this.sim.count} 回同じコンパイルエラーで止まりました。`
			: `run_sim stopped at the same compile error ${this.sim.count} times with the same file contents.`) + `\n${this.portCue(evidence)}` };
	}

	private portCue(evidence: string[]): string {
		const lines = evidence.map((line) => `  ${line}`).join("\n");
		return this.ja
			? `回復手順: 名前付きポート接続とモジュールのポート一覧が一致していないようです:\n${lines}\n接続側とモジュール宣言の両方を確認し、ポート名または接続先を診断してください。どちらを変更すべきか判断できない場合は、曖昧さを報告してください。変更後に run_sim を再実行してください。`
			: `Recovery: a named port connection appears not to match the module's port list:\n${lines}\nInspect both the connection and module declaration and diagnose the port name or target. If the correct change is unclear, report the ambiguity. Rerun run_sim after a change.`;
	}

	private editCue(rel: string, file: string, args: Record<string, unknown>, count: number, what: string): string {
		const lines = file.replace(/\r\n?/g, "\n").split("\n");
		if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
		const total = lines.length;
		const parsed = editTexts(args);
		const source = parsed.ok ? parsed.oldText : String(args.content ?? "");
		const wanted = source.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.length > 3);
		let anchor: number | undefined;
		for (const line of wanted) {
			const hits = lines.flatMap((text, i) => text.trim() === line ? [i + 1] : []);
			if (hits.length === 1) { anchor = hits[0]; break; }
		}
		const from = anchor ? Math.max(1, anchor - 3) : 1;
		const to = anchor ? Math.min(total, anchor + 12) : Math.min(total, 120);
		const read = this.tools.has("read_file")
			? (this.ja ? `まず正確な行を読んでください: read_file path: ${rel} from: ${from} to: ${to} (ファイルは ${total} 行)。` : `Read the exact lines first: read_file path: ${rel} from: ${from} to: ${to} (the file has ${total} lines).`)
			: "";
		// Codex review of 493466b-s1 t03: a generated bench is repaired through its section, never by line ranges.
		const generated = file.includes("CHECKS BEGIN") && file.includes("CHECKS END") && this.tools.has("tb_checks");
		const fix = generated
			? (this.ja ? `${rel} は生成されたテストベンチです。tb_checks path: ${rel} で CHECKS の間をまとめて書き直してください (刺激とチェックの文だけ。マーカーや $finish は書かない)。` : `${rel} is a generated bench: rewrite its CHECKS section with tb_checks path: ${rel} (stimulus and check statements only, no markers or $finish).`)
			: this.tools.has("replace_lines")
			? (this.ja ? `次に、read_file が示す行番号で replace_lines path: ${rel} from: <最初の行> to: <最後の行> を使って、その範囲だけを置き換えてください。` : `Then replace only that range with replace_lines path: ${rel} from: <first line> to: <last line>, using the line numbers read_file shows.`)
			: (this.ja ? `次に、表示された行をそのまま old_text にコピーし、======= 行の後に新しいテキストを書いて edit_text を使ってください。` : `Then use edit_text with the lines copied exactly as shown, a line =======, and the new text.`);
		const head = this.ja
			? `回復手順: ${rel} への edit_text が成功した編集なしで ${count} 回同じ理由で失敗しました (${what})。`
			: `Recovery: edit_text on ${rel} failed ${count} times the same way (${what}) with no successful edit.`;
		const last = this.ja ? "もう一度同じ失敗をすると、この試行は終了します。" : "One more identical failure ends this attempt.";
		return [head, read, fix, last].filter(Boolean).join(" ");
	}

	private pathKey(value: unknown): string | undefined {
		const resolved = resolveInWorkspace(this.workspace, String(value ?? ""));
		return resolved.ok ? resolved.rel.replace(/\\/g, "/") : undefined;
	}

	private readText(rel: string): string | undefined {
		const resolved = resolveInWorkspace(this.workspace, rel);
		if (!resolved.ok) return undefined;
		try { return readFileSync(resolved.abs, "utf8"); } catch { return undefined; }
	}

	/** Conservative ordered-input fingerprint. Dependencies/macros or large/unbounded inputs make us abstain. */
	private inputKey(files: unknown): string | undefined {
		const names = String(files ?? "").split(/\s+/).filter(Boolean);
		const rels = names.map((name) => this.pathKey(name));
		if (rels.length === 0 || rels.length > MAX_INPUT_FILES || rels.some((rel) => rel === undefined)) return undefined;
		const hash = createHash("sha256");
		for (const rel of rels as string[]) {
			const resolved = resolveInWorkspace(this.workspace, rel);
			if (!resolved.ok) return undefined;
			try {
				const bytes = readFileSync(resolved.abs);
				if (bytes.length > MAX_INPUT_BYTES) return undefined;
				const source = bytes.toString("utf8");
				// Includes and preprocessor state can pull in inputs that this list does not capture.
				if (/^\s*`(?:include|define|undef|ifdef|ifndef|elsif|else|endif)\b/m.test(source)) return undefined;
				hash.update(rel).update("\0").update(bytes).update("\0");
			} catch { return undefined; }
		}
		return hash.digest("hex");
	}
}

/** The cue language follows the task text: Japanese when it contains kana or kanji. */
export function taskIsJapanese(task: string): boolean {
	return /[\u3040-\u30ff\u4e00-\u9fff]/.test(task);
}
