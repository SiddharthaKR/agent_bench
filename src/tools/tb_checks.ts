import * as fs from "node:fs/promises";
import type { ToolContext, ToolSpec } from "../types.ts";
import { noteWritten, resolveInWorkspace } from "./paths.ts";
import { protectedRefusal } from "./edit_policy.ts";
import { autofixVerilog } from "./autofix.ts";
import { copiedLineNumbers, lineNumbersNote, omittedContentRefusal } from "../omitted-content.ts";
import { checkHarnessStatements, harnessSubset, sectionGuide } from "../tbgen.ts";
import { blank } from "./hdl_check.ts";

const BEGIN = "CHECKS BEGIN";
const END = "CHECKS END";

export type TbChecksPlan = { ok: false; text: string } | { ok: true; rel: string; abs: string; before: string; after: string; text: string };

/**
 * TB-R2: whether a bench's CHECKS section may hold these statements, for tb_checks and for raw edits of the section
 * alike. The bench's text says which rules apply: a harness bench (Factory) declares its subset; any bench gets the
 * structural, marker and comment-only checks. Loops, repeat and parameterized values stay allowed. A section without a
 * check is still written (a stimulus-only update); the bench itself reports that no checks ran.
 */
export function sectionProblem(section: string, bench: string, rel: string): string | undefined {
	if (/^\s*(?:module|endmodule|task|endtask|function|endfunction|initial|always)\b/m.test(blank(section))) {
		return "Give only statements for inside the initial block: assignments, tick; and check(...) calls. No module, task, initial or always lines.";
	}
	const head = bench.split("\n");
	const begin = head.findIndex((line) => line.includes(BEGIN));
	const subset = harnessSubset(head.slice(0, Math.max(begin, 0)).join("\n"));
	// RFSoC board t03: a section of comments only (often the template's own hints sent back) runs no check.
	if (!blank(section).trim()) {
		const guide = subset ? "" : sectionGuide(bench);
		return `Nothing was written to ${rel}: the section has only comments, which run no check. Give statements: assignments, tick; and check(...) calls.${guide ? `\n${guide}` : ""}`;
	}
	// REL3-A6 S2: a harness bench declares the only statements its section may hold; anything else is refused unwritten.
	const problem = subset && checkHarnessStatements(section, subset);
	if (problem) return `Nothing was written to ${rel}. ${problem}`;
	// Codex review of 493466b-s1 t03: $finish or $stop in the section ends the bench before its summary.
	const stop = /\$(?:finish|stop)\b/.exec(blank(section));
	if (stop) return `Nothing was written to ${rel}: the section may not call ${stop[0]}; the bench already ends itself after the section and prints the summary. Write only stimulus and checks.`;
	// Codex review: a marker inside the section, even in a comment, would move the next edit's boundary.
	if (section.includes(BEGIN) || section.includes(END)) return `Nothing was written to ${rel}: the section may not contain the CHECKS BEGIN or CHECKS END markers, not even in a comment.`;
	return undefined;
}

/**
 * Chain-10/11 t03: statements sent inside one whole initial begin ... end (comments and blank lines around it allowed)
 * are its body; anything else, including a second block or a statement after its end, is left for sectionProblem.
 */
export function unwrapInitial(body: string): string | undefined {
	const lines = body.replace(/\r\n?/g, "\n").split("\n");
	const code = blank(lines.join("\n")).split("\n");
	const used = code.map((line, i) => (line.trim() ? i : -1)).filter((i) => i >= 0);
	if (used.length < 2) return undefined;
	const first = used[0]!, last = used.at(-1)!;
	if (!/^\s*initial\s+begin\s*$/.test(code[first]!) || !/^\s*end\s*$/.test(code[last]!)) return undefined;
	const inner = code.slice(first + 1, last).join("\n");
	if (/^\s*(?:module|endmodule|task|endtask|function|endfunction|initial|always)\b/m.test(inner)) return undefined;
	// Every begin inside is closed inside, so the last end closes the wrapper.
	const opens = (inner.match(/\bbegin\b/g) ?? []).length, closes = (inner.match(/\bend\b/g) ?? []).length;
	if (opens !== closes) return undefined;
	return [...lines.slice(0, first), ...lines.slice(first + 1, last), ...lines.slice(last + 1)].join("\n");
}

/** Works out the bench rewrite without writing it. The session previews it for approval; the tool then applies the same result. */
export async function planTbChecks(args: Record<string, unknown>, ctx: ToolContext): Promise<TbChecksPlan> {
	const target = resolveInWorkspace(ctx.workspace, String(args.path ?? ""));
	if (!target.ok) return { ok: false, text: target.text };
	const refusal = protectedRefusal("write_file", args, ctx);
	if (refusal) return { ok: false, text: refusal };
	// RV4a: statements copied with read_file's line numbers are used without them.
	const unnumbered = copiedLineNumbers(args.content, target.rel);
	const body = unnumbered ? unnumbered.text : String(args.content ?? "");
	const omitted = omittedContentRefusal(body, target.rel, "replacement statements");
	if (omitted) return { ok: false, text: omitted };
	if (!body.trim()) return { ok: false, text: "Give the statements after the --- line." };
	let text: string;
	try { text = (await fs.readFile(target.abs, "utf8")).replace(/\r\n/g, "\n"); } catch { return { ok: false, text: `File not found: ${target.rel}. Create it with tb_skeleton first.` }; }
	const lines = text.split("\n");
	const begin = lines.findIndex((line) => line.includes(BEGIN));
	const end = lines.findIndex((line) => line.includes(END));
	if (begin === -1 || end === -1 || end <= begin) return { ok: false, text: `${target.rel} has no CHECKS BEGIN and CHECKS END lines, so tb_checks cannot edit it. The file already exists: edit it with edit_text or replace_lines instead.` };
	const unwrapped = unwrapInitial(body);
	const fixed = autofixVerilog(unwrapped ?? body);
	if (unwrapped !== undefined) fixed.notes.unshift(ctx.ja
		? "送られた文を囲む initial begin と end を取り除きました。次回は文だけを送ってください (テストベンチの initial ブロックはすでにあります)。"
		: "I removed the initial begin and end around your statements: the bench already has its initial block. Next time send only the statements.");
	const problem = sectionProblem(fixed.text, text, target.rel);
	if (problem) return { ok: false, text: problem };
	const subset = harnessSubset(lines.slice(0, begin).join("\n"));
	const section = fixed.text.replace(/\r\n/g, "\n").split("\n").filter((line, index, all) => !(line.trim() === "" && (index === 0 || index === all.length - 1))).map((line) => (line.trim() === "" ? "" : `\t\t${line.trim()}`));
	const next = [...lines.slice(0, begin + 1), ...section, ...lines.slice(end)];
	const checks = blank(section.join("\n")).split("\n").filter((line) => (subset ? /\bcheck_\w+\s*\(/ : /\bcheck(?:_hex)?\s*\(/).test(line)).length;
	const message = [`Wrote ${section.length} lines with ${checks} checks into ${target.rel}.`, ...fixed.notes, checks === 0 ? "There is no check(...) call yet; add checks." : ""].filter(Boolean).join("\n");
	return { ok: true, rel: target.rel, abs: target.abs, before: text, after: next.join("\n"), text: unnumbered ? `${message}\n${lineNumbersNote(unnumbered, ctx.ja)}` : message };
}

/**
 * The text before and after a bench's CHECKS section (marker lines included), or undefined without both markers.
 * markers is how many marker lines there are: exactly two in a well-formed bench.
 */
function scaffold(text: string): { head: string; tail: string; section: string; markers: number } | undefined {
	const lines = text.replace(/\r\n?/g, "\n").split("\n");
	const begin = lines.findIndex((line) => line.includes(BEGIN));
	const end = lines.findIndex((line) => line.includes(END));
	if (begin === -1 || end === -1 || end <= begin) return undefined;
	const markers = lines.filter((line) => line.includes(BEGIN) || line.includes(END)).length;
	return { head: lines.slice(0, begin + 1).join("\n"), tail: lines.slice(end).join("\n"), section: lines.slice(begin + 1, end).join("\n"), markers };
}

const RESTRUCTURE = /\b(?:restructure|rewrite|rebuild|replace)\b|作り直|書き直|構成を変え|構成を変更|置き換え/i;
/** What the verb must act on for the scaffold to open: the bench's structure, not its checks. */
const STRUCTURE = /\b(?:scaffold|structure|harness|markers?|whole (?:file|bench|testbench)|entire (?:file|bench|testbench)|plain (?:bench|testbench)|without (?:the )?CHECKS)\b|足場|構造|構成|全体|マーカー|CHECKS (?:を|なし)/i;
const CHECKS_ONLY = /\b(?:only (?:the )?checks|checks only|just the checks|the checks? (?:section|block))\b|チェックだけ|チェックのみ|チェック部分/i;
const KEEP = /\b(?:do not|don't|never|without)\s+(?:\w+\s+){0,3}(?:restructur|rewrit|rebuild|replac|chang|modif|edit|touch)|\b(?:leave|keep)\b[^.。]*\b(?:unchanged|as is|intact)\b|変更しない|変えない|書き直さない|そのまま/i;

/**
 * Codex TB-R1 review: only an explicit request to restructure that bench, named by its project path, opens the generated
 * scaffold to raw edits. A file name alone ("run tb_counter.sv, leave it unchanged", "fix checks in tb_counter.sv")
 * grants nothing, a keep/negation wins, and a same-named bench in another folder is not the target. EN and JA.
 */
export function asksToRestructure(request: string, rel: string): boolean {
	const text = request.replace(/\\/g, "/");
	// The whole project path, not a longer path ending in it (other/sim/tb.v) and not the bare file name.
	const path = new RegExp(`(?:^|[^\\w./-])(?:\\./)?${rel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w/-]|\\.\\w)`);
	// One clause holds the target, a structural verb and a structural object, with no keep, negation or checks-only scope.
	const clauses = text.split(/(?<=[.!?])\s+|(?<=。)|[;,、]|\s(?:and|then|but|while)\s/i);
	return clauses.some((clause) => path.test(clause) && RESTRUCTURE.test(clause) && STRUCTURE.test(clause) && !CHECKS_ONLY.test(clause) && !KEEP.test(clause));
}

/**
 * Review TB-R1 (t03 c7880aa4-s1: replace_lines put duplicate stimulus at line 13, outside CHECKS, and the bench never
 * compiled again). A bench with CHECKS markers is treated as generated (the markers are the signal, not proof of who
 * wrote it); a raw edit may change only its section. Found from the file, not its path, so aliases and resumed
 * sessions are covered.
 */
export function scaffoldRefusal(tool: string, planned: { path: string; before: string; after: string; isNew: boolean }, request: string, ja: boolean): string | undefined {
	if (!["write_file", "edit_text", "replace_lines"].includes(tool) || planned.isNew) return undefined;
	const before = scaffold(planned.before);
	if (!before) return undefined;
	if (asksToRestructure(request, planned.path)) return undefined;
	const after = scaffold(planned.after);
	// TB-R2: a section changed by a raw edit meets the same rules as one written by tb_checks, markers included.
	if (after && after.head === before.head && after.tail === before.tail && after.markers === 2) return after.section === before.section ? undefined : sectionProblem(after.section, planned.after.replace(/\r\n?/g, "\n"), planned.path);
	return ja
		? `${planned.path} には CHECKS BEGIN と CHECKS END のマーカーがあるため、生成されたテストベンチとして扱い、マーカーの外側と 2 つのマーカー自体は変更しません。この ${tool} はそれを変えるため、書き込みませんでした。刺激とチェックは tb_checks で CHECKS の間に書いてください (同じパスで呼ぶと、その区間だけを置き換えます)。`
		: `${planned.path} has CHECKS BEGIN and CHECKS END markers, so it is kept as a generated bench: everything outside them, and the two markers themselves, stay as they are. This ${tool} call changes that, so nothing was written. Put stimulus and checks between the markers with tb_checks on the same path; it replaces only that section.`;
}

/** Replaces only the marked section of a testbench made by tb_skeleton, so the generated parts stay intact. */
export const tbChecks: ToolSpec = {
	name: "tb_checks",
	summary: "Put stimulus and checks into a testbench made by tb_skeleton; replaces only the marked section.",
	args: [{ name: "path", type: "string", required: true, help: "testbench file made by tb_skeleton" }],
	body: { help: "the statements for the section: assignments, tick; and check(...) calls" },
	async run(args, ctx) {
		const plan = await planTbChecks(args, ctx);
		if (!plan.ok) return { ok: false, text: plan.text };
		await fs.writeFile(plan.abs, plan.after, "utf8");
		noteWritten(ctx, plan.rel);
		return { ok: true, text: plan.text };
	},
};
