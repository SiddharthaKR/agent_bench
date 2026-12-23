import * as fs from "node:fs/promises";
import { editHints } from "./edit_hints.ts";
import type { ToolSpec } from "../types.ts";
import { noteWritten, resolveInWorkspace, writeWorkspaceText, notFoundText } from "./paths.ts";
import { recordEdit } from "./edit_view.ts";
import { isNotFound, numbered, splitLines } from "./util.ts";
import { protectedRefusal } from "./edit_policy.ts";
import { autofixVerilog } from "./autofix.ts";
import { blank, hdlContentRefusal } from "./hdl_check.ts";
import { omittedContentRefusal } from "../omitted-content.ts";
import { pythonStructureRefusal } from "./python_structure.ts";
import { sectionCompileRegression } from "./tb_compile_guard.ts";
import type { ToolContext } from "../types.ts";

const CONTEXT = 2;
const ECHO_CAP = 40;
/** In the body, this line separates the text to find from the text to put in its place. */
export const SEPARATOR = "=======";

export type EditTextPlan =
	| { ok: true; after: string; count: number; tolerant: boolean; firstLine: number; newLines: number }
	| { ok: false; text: string };

/** A body split by its only bare --- line, kept when the old part matches `source` once and the new part differs. */
function dashSeparated(lines: string[], source: string): { oldText: string; newText: string } | undefined {
	const at = lines.flatMap((line, i) => line.trim() === "---" ? [i] : []);
	if (at.length !== 1) return undefined;
	const oldText = lines.slice(0, at[0]).join("\n");
	const rest = lines.slice(at[0]! + 1);
	while (rest.length && rest[rest.length - 1]!.trim() === "") rest.pop();
	const newText = rest.join("\n");
	if (oldText.trim() === "" || newText.trim() === "" || oldText.trim() === newText.trim()) return undefined;
	// The whole body already in the file means the --- is the file's own text (a Markdown rule), not a boundary.
	if (source.includes(`${oldText}\n---\n${newText}`)) return undefined;
	// Exact and unique only: a whitespace-tolerant match could change indentation-sensitive source (Codex CR-02).
	const plan = planEditText(source, oldText, newText, false, "");
	return plan.ok && !plan.tolerant ? { oldText, newText } : undefined;
}

/** A ready call offered in a refusal: shown only when the same guards the session uses accept its result (RV4d). */
export type Offer = { oldText: string; newText: string; /** The refusal with the ready call. */ text: string; /** The refusal up to the offer. */ head: string };
type Several = { refusal: string; offer?: Offer } | { apply: { oldText: string; newText: string; call: string } };

/** Markup where a short line of = underlines a heading: never read as a separator. */
const MARKUP = /\.(?:md|markdown|rst)$/i;
/** Indentation is meaning here: a whitespace-tolerant match could change it, so a recovered edit must match exactly. */
const INDENT_SENSITIVE = /(?:\.(?:py|pyw|ya?ml|mk)|(?:^|\/)Makefile)$/i;

/**
 * RV4c: the one change written before a nested @tool line (the model did not close the first call). Applied only when it
 * is complete (one separator, old and new text that differ) and its old text matches the file once: exactly, or ignoring
 * indentation when the file's own lines and indent can be used (exactAnchor). The nested call is never written or run.
 */
function nestedChange(change: readonly string[], source: string, rel: string): { oldText: string; newText: string } | undefined {
	const seps = change.flatMap((line, i) => /^={3,}$/.test(line.trim()) ? [i] : []);
	if (seps.length !== 1 || (MARKUP.test(rel) && change[seps[0]!]!.trim().length < 5)) return undefined;
	const oldText = change.slice(0, seps[0]).join("\n");
	const newText = change.slice(seps[0]! + 1).join("\n").replace(/\n+$/, "");
	if (oldText.trim() === "" || newText.trim() === "" || oldText.trim() === newText.trim()) return undefined;
	const plan = planEditText(source, oldText, newText, false, rel);
	if (!plan.ok) return undefined;
	if (!plan.tolerant) return { oldText, newText };
	const canonical = exactAnchor(source, plan.firstLine, oldText, newText);
	const exact = canonical && planEditText(source, canonical.old, canonical.new, false, rel);
	return exact && exact.ok && !exact.tolerant ? { oldText: canonical.old, newText: canonical.new } : undefined;
}

/**
 * RV4b: a body whose only separator is a line of 3 or 4 = (models miscount it), read as the separator when the old text
 * matches the file once and the new text differs. The --- recovery's rules, except that a whitespace-tolerant match is
 * kept, as for a proper separator, where indentation carries no meaning. Never in Markdown or reStructuredText.
 */
function shortSeparated(lines: readonly string[], source: string, rel: string): { oldText: string; newText: string; length: number } | undefined {
	if (MARKUP.test(rel)) return undefined;
	const at = lines.flatMap((line, i) => /^={3,4}$/.test(line.trim()) ? [i] : []);
	if (at.length !== 1 || lines.some((line) => /^=+$/.test(line.trim()) && !/^={3,4}$/.test(line.trim()) || line.trim() === "---")) return undefined;
	const oldText = lines.slice(0, at[0]).join("\n");
	const rest = lines.slice(at[0]! + 1);
	while (rest.length && rest[rest.length - 1]!.trim() === "") rest.pop();
	const newText = rest.join("\n");
	if (oldText.trim() === "" || newText.trim() === "" || oldText.trim() === newText.trim()) return undefined;
	// The whole body already in the file means the line of = is the file's own text, not a boundary.
	if (source.includes(`${oldText}\n${lines[at[0]!]}\n${newText}`)) return undefined;
	const plan = planEditText(source, oldText, newText, false, "");
	if (!plan.ok || (plan.tolerant && INDENT_SENSITIVE.test(rel))) return undefined;
	return { oldText, newText, length: lines[at[0]!]!.trim().length };
}

/**
 * RFSoC board t04 (every round where it failed): several changes in one body, each "old, a line of ===, new", separated by
 * bare --- lines, sometimes with another @tool call inside before @end. The refusal says so and gives the first change
 * whose old text the file has exactly once as a ready call (RV4c: or applies that change when it is the only one before
 * a nested call). Undefined when the body is not of that shape, or when the
 * whole body is already the file's own text.
 */
function severalChanges(lines: readonly string[], source: string | undefined, rel: string): Several | undefined {
	const nested = lines.findIndex((line) => /^@tool\s+\w+/.test(line.trim()));
	const own = nested === -1 ? lines : lines.slice(0, nested);
	const blocks: string[][] = [[]];
	for (const line of own) if (line.trim() === "---") blocks.push([]); else blocks.at(-1)!.push(line);
	// cd49f011-s1 t08: "old, ---, =======, new": a block that opens with the separator continues the block before it
	// when that one has none, so the stray --- does not leave a change with empty old text.
	const isSep = (line: string) => /^={3,}$/.test(line.trim());
	for (let i = blocks.length - 1; i > 0; i--) {
		const first = blocks[i]!.find((line) => line.trim() !== "");
		if (first !== undefined && isSep(first) && !blocks[i - 1]!.some(isSep) && blocks[i - 1]!.some((line) => line.trim() !== "")) blocks.splice(i - 1, 2, [...blocks[i - 1]!, ...blocks[i]!]);
	}
	const changes = blocks.filter((b) => b.some((line) => /^={3,}$/.test(line.trim())));
	if (changes.length < 2 && !(nested !== -1 && changes.length)) return undefined;
	// One proper separator, in the first block, is one change whose new text has a --- rule or a heading underline.
	const proper = own.flatMap((line, i) => /^={5,}$/.test(line.trim()) ? [i] : []);
	if (nested === -1 && proper.length === 1 && blocks[0]!.some((line) => /^={5,}$/.test(line.trim()))) return undefined;
	if (source !== undefined && source.includes(own.join("\n").trim())) return undefined;
	// RV4c: one complete change and then another call: apply the change, never the call.
	if (nested !== -1 && changes.length === 1 && source !== undefined && blocks.filter((b) => b.some((line) => line.trim() !== "")).length === 1) {
		const applied = nestedChange(changes[0]!, source, rel);
		if (applied) return { apply: { ...applied, call: lines[nested]!.trim() } };
	}
	const call = nested === -1 ? "" : `another call (${lines[nested]!.trim()}) inside it before @end`;
	const head = changes.length === 1 && call
		? `edit_text makes one change per call, and your text has a change and ${call}. Nothing changed, and that call was not run. Send each call on its own, ending with @end.`
		: `edit_text makes one change per call, and your text has ${changes.length} change${changes.length === 1 ? "" : "s"} separated by --- lines${call ? `, and ${call}` : ""}. Nothing changed${call ? ", and that call was not run" : ""}. Send them one at a time.`;
	let firstProblem = "";
	for (const change of changes) {
		const seps = change.flatMap((line, i) => /^={3,}$/.test(line.trim()) ? [i] : []);
		const oldText = change.slice(0, seps[0]).join("\n");
		const newText = change.slice(seps[0]! + 1, seps[1] ?? change.length).join("\n").replace(/\n+$/, "");
		const same = oldText.trim() === newText.trim();
		const plan = source === undefined || seps.length !== 1 || same ? undefined : planEditText(source, oldText, newText, false, rel);
		// A unique match that differs only in indentation (cd49f011-s2/s3 t04: the port list sent without its indent): offer
		// the file's own lines as old text, with the new lines given the same indent, only when the sent lines all start at
		// column 0 and the file's matched lines share one indent. Never applied here.
		const at = plan?.ok && plan.tolerant ? plan.firstLine : undefined;
		const canonical = at === undefined ? undefined : exactAnchor(source!, at, oldText, newText);
		if (canonical && at !== undefined) {
			const lead = `${head}\nThe ${change === changes[0] ? "first" : "first that applies"}, ready to send with the file's own lines and indentation (lines ${at}-${at + canonical.old.split("\n").length - 1}):`;
			return { refusal: `${lead}\n@tool edit_text\npath: ${rel}\n---\n${canonical.old}\n${SEPARATOR}\n${canonical.new}\n@end`, offer: { oldText: canonical.old, newText: canonical.new, text: `${lead}\n@tool edit_text\npath: ${rel}\n---\n${canonical.old}\n${SEPARATOR}\n${canonical.new}\n@end`, head } };
		}
		// Identical text is the problem only when the old text is in the file (cd49f011-s1 t08); otherwise its absence is.
		const probe = same && source !== undefined && oldText.trim() !== "" ? planEditText(source, oldText, `${oldText}\u0000`, false, rel) : undefined;
		if (!firstProblem && probe && !probe.ok && /^old_text was not found/.test(probe.text) && /match lines|but not starting/.test(probe.text)) firstProblem = probe.text.replace(/^old_text was not found in \S+, even ignoring whitespace\. Nothing changed\. /, "");
		if (!firstProblem && probe?.ok) firstProblem = `its old and new text are the same, so it would change nothing in ${rel}: after ${SEPARATOR}, give the lines as they should be.`;
		if (plan?.ok && !plan.tolerant) {
			const text = `${head}\nThe ${change === changes[0] ? "first" : "first that applies"}, ready to send (its separator written as ${SEPARATOR}):\n@tool edit_text\npath: ${rel}\n---\n${oldText}\n${SEPARATOR}\n${newText}\n@end`;
			return { refusal: text, offer: { oldText, newText, text, head } };
		}
		// planEditText's own diagnosis names the first differing line; use it rather than the first line of old text.
		if (!firstProblem && plan && !plan.ok) firstProblem = plan.text.replace(/^old_text was not found in \S+, even ignoring whitespace\. Nothing changed\. /, "");
		if (!firstProblem) {
			const shown = oldText.trim().split("\n")[0]!.trim();
			firstProblem = source !== undefined && !source.replace(/[ \t]+/g, " ").includes(oldText.trim().replace(/[ \t]+/g, " "))
				? `the old text "${shown}" is not in ${rel}. Old text must be lines the file has now; to add a line, use the line it goes after as old text, then ${SEPARATOR}, then that line with the new one.`
				: seps.length !== 1 ? "it has more than one separator line." : oldText === newText ? "its old and new text are the same." : `the old text "${shown}" is not in ${rel} exactly once.`;
		}
	}
	return { refusal: `${head}\n${changes.length === 1 ? "It is not ready to apply: " : "None of them is ready to apply: in the first, "}${firstProblem}` };
}

/** The file's lines for a whitespace-tolerant match, and the new lines indented the same; undefined unless unambiguous. */
function exactAnchor(source: string, firstLine: number, oldText: string, newText: string): { old: string; new: string } | undefined {
	const sent = oldText.split("\n").filter((line) => line.trim() !== "");
	if (sent.some((line) => /^\s/.test(line)) || newText.split("\n").some((line) => /^\s/.test(line))) return undefined;
	const file = source.split("\n").slice(firstLine - 1, firstLine - 1 + sent.length);
	const indent = /^[ \t]*/.exec(file[0] ?? "")![0];
	if (!indent || file.some((line) => !line.startsWith(indent) || /^\s/.test(line.slice(indent.length)))) return undefined;
	return { old: file.join("\n"), new: newText.split("\n").map((line) => line.trim() === "" ? line : indent + line).join("\n") };
}

/**
 * RFSoC board t03/t05 (16 of 45 graded edit_text calls): a body with no separator that is a whole Verilog module, or VHDL
 * entity, the file already defines: a rewrite of the file sent to edit_text. Returns that unit's name.
 */
function wholeUnitRewrite(lines: readonly string[], source: string | undefined): string | undefined {
	if (source === undefined) return undefined;
	const code = blank(lines.join("\n"));
	const file = blank(source);
	const verilog = /\bmodule\s+([A-Za-z_]\w*)/.exec(code);
	if (verilog && /\bendmodule\b/.test(code) && new RegExp(`\\bmodule\\s+${verilog[1]}\\b`).test(file)) return verilog[1];
	const vhdl = /\bentity\s+([A-Za-z_]\w*)\s+is\b/i.exec(code);
	if (vhdl && /\bend\b/i.test(code) && new RegExp(`\\bentity\\s+${vhdl[1]}\\s+is\\b`, "i").test(file)) return vhdl[1];
	return undefined;
}

export type EditTexts =
	| { ok: true; oldText: string; newText: string; recovered?: "dash-separator" | "short-separator" | "nested-call"; separatorLength?: number; nestedCall?: string }
	| { ok: false; text: string; offer?: Offer };

/**
 * Old and new text from the arguments, or from the body: old text, a line of =======, new text.
 * With the file's current text as `source`, a body split by one bare --- line instead is read as an edit only when
 * its old part matches the file once (exact, or the existing whitespace-tolerant match) and its new part is a change.
 */
export function editTexts(args: Record<string, unknown>, source?: string): EditTexts {
	if (typeof args.old_text === "string") {
		// A missing new_text is not a deletion; an explicit empty one is.
		if (typeof args.new_text !== "string") return { ok: false, text: "edit_text has old_text but no new_text. Give new_text (empty to delete the old text). Nothing changed." };
		return { ok: true, oldText: args.old_text.replace(/\r\n?/g, "\n"), newText: args.new_text.replace(/\r\n?/g, "\n") };
	}
	const body = typeof args.content === "string" ? args.content.replace(/\r\n?/g, "\n") : "";
	const lines = body.split("\n");
	const several = severalChanges(lines, source, String(args.path ?? "the file"));
	if (several && "apply" in several) return { ok: true, oldText: several.apply.oldText, newText: several.apply.newText, recovered: "nested-call", nestedCall: several.apply.call };
	if (several) return { ok: false, text: several.refusal, ...(several.offer ? { offer: several.offer } : {}) };
	// Codex review of 493466b-s1 t08: another call inside the body, even without a separator; the inner call never runs.
	const inner = lines.find((line) => /^@tool\s+\w+/.test(line.trim()) && !(source ?? "").includes(line.trim()));
	if (inner) return { ok: false, text: `edit_text makes one change per call, and your text has another call (${inner.trim()}) inside it before @end. Nothing changed, and that call was not run. Send each call on its own, ending with @end.` };
	// Models often miscount the equals signs; accept any line of 5 or more.
	const at = lines.findIndex((line) => /^={5,}$/.test(line.trim()));
	if (at === -1) {
		const dashed = source === undefined ? undefined : dashSeparated(lines, source);
		if (dashed) return { ok: true, ...dashed, recovered: "dash-separator" };
		const shortSep = source === undefined ? undefined : shortSeparated(lines, source, String(args.path ?? ""));
		if (shortSep) return { ok: true, oldText: shortSep.oldText, newText: shortSep.newText, recovered: "short-separator", separatorLength: shortSep.length };
		const unit = wholeUnitRewrite(lines, source);
		if (unit) {
			const rel = String(args.path ?? "the file");
			return { ok: false, text: `edit_text changes part of a file: old text, a line ${SEPARATOR}, then new text. Your text has no ${SEPARATOR} line and is a whole new version of ${/\.vhdl?$/i.test(rel) ? "entity" : "module"} ${unit}, which ${rel} already defines, so it looks like a rewrite of the file. To replace the whole file, send the same text with write_file (path: ${rel}) instead. (replace_all: true replaces every match of the old text; it does not replace the file.) Nothing changed.` };
		}
		// A short line of = is reported, never used: it may be a Markdown heading underline meant as text.
		const short = lines.findIndex((line) => /^={2,4}$/.test(line.trim()));
		const dash = lines.findIndex((line) => line.trim() === "---");
		const append = short === -1 && dash === -1 && newCodeOnly(lines, source) ? appendExample(String(args.path ?? ""), lines, source!) : undefined;
		const hint = short !== -1 ? ` Your text has ${lines[short]!.trim().length} equals signs on line ${short + 1}; the separator line is exactly ${SEPARATOR} (7).`
			: dash !== -1 ? dashHint(lines, dash)
			: newCodeOnly(lines, source) ? ` None of these lines are in ${String(args.path ?? "the file")}, so this looks like new code only. To add it, give an existing line next to where it goes as the old text, then ${SEPARATOR}, then that line with your new code.` : "";
		const lead = `edit_text needs the text to find, then a line ${SEPARATOR}, then the new text, after the --- line.${hint}`;
		if (append) return { ok: false, text: `${lead}${append.text} Nothing changed.`, offer: { oldText: append.oldText, newText: append.newText, text: `${lead}${append.text} Nothing changed.`, head: `${lead} Nothing changed.` } };
		return { ok: false, text: `${lead} Nothing changed.` };
	}
	// Models sometimes wrap the edit in merge-conflict markers; drop a leading <<<<< and trailing >>>>> line.
	const before = lines.slice(0, at);
	const after = lines.slice(at + 1);
	if (/^<{5,}/.test(before[0]?.trim() ?? "")) before.shift();
	while (after.length && after[after.length - 1]?.trim() === "") after.pop();
	if (/^>{5,}/.test(after[after.length - 1]?.trim() ?? "")) after.pop();
	return { ok: true, oldText: before.join("\n"), newText: after.join("\n") };
}

/**
 * RFSoC board t03 c7880aa4-s1: the hint for a --- line inside the text. It gives no line number, which a model read as a file
 * line and sent to replace_lines, and says when both sides are the same, as no separator would make that a change.
 */
function dashHint(lines: readonly string[], dash: number): string {
	const same = lines.slice(0, dash).join("\n").trim() === lines.slice(dash + 1).join("\n").trim();
	return ` Your text has a --- line between old and new text; --- only separates the arguments from the body, so put ${SEPARATOR} there instead.${same ? ` Also, the text before and after that --- line is the same, so nothing would change: after ${SEPARATOR}, give the text as it should be.` : ""}`;
}

/** A body none of whose non-empty lines the file has, compared with surrounding whitespace ignored (Daily H1.4, RFSoC board t08). */
function newCodeOnly(lines: readonly string[], source: string | undefined): boolean {
	if (source === undefined) return false;
	const present = new Set(source.replace(/\r\n?/g, "\n").split("\n").map((line) => line.trim()));
	const real = lines.map((line) => line.trim()).filter((line) => line !== "");
	return real.length > 0 && real.every((line) => !present.has(line));
}

/** A line that closes the file's last block: new code goes before it. */
const CLOSER = /^\s*(?:endmodule|endpackage|endinterface|endclass|endprogram|end(?:\s+\w+)*\s*;|\}\s*;?|\)\s*;?)\s*$/i;

/**
 * Daily (RFSoC board t08, five identical refused calls): a ready-to-send call that adds the new code at the end of the file,
 * anchored on the file's own last lines, copied exactly and found once. Before a closing endmodule / end / brace.
 */
function appendExample(rel: string, lines: readonly string[], source: string): { text: string; oldText: string; newText: string } | undefined {
	const file = source.replace(/\r\n?/g, "\n").split("\n");
	while (file.length && file[file.length - 1]!.trim() === "") file.pop();
	const code = [...lines];
	while (code.length && code[code.length - 1]!.trim() === "") code.pop();
	while (code.length && code[0]!.trim() === "") code.shift();
	if (!file.length || !code.length || code.length > 40) return undefined;
	for (let k = 1; k <= Math.min(3, file.length); k++) {
		const anchor = file.slice(-k);
		const text = anchor.join("\n");
		if (source.replace(/\r\n?/g, "\n").split(text).length !== 2) continue;
		const closes = CLOSER.test(anchor[anchor.length - 1]!);
		const replacement = closes ? [...anchor.slice(0, -1), ...code, anchor[anchor.length - 1]!] : [...anchor, ...code];
		return { text: `\nTo add it at the end of ${rel}${closes ? `, before its last line` : ""}, send exactly this (its old text is the file's last ${k === 1 ? "line" : `${k} lines`}, copied):\n@tool edit_text\npath: ${rel}\n---\n${text}\n${SEPARATOR}\n${replacement.join("\n")}\n@end\nIf it belongs elsewhere, use the line it goes after as the old text instead.`, oldText: text, newText: replacement.join("\n") };
	}
	return undefined;
}

const clip = (line: string) => line.length > 80 ? `${line.slice(0, 77)}...` : line;

/** Where an unmatched old_text departs from the file, compared line by line with surrounding whitespace ignored. */
function mismatchDetail(lines: readonly string[], wanted: readonly string[], rel: string): string {
	let best = { at: -1, run: 0 };
	for (let i = 0; i < lines.length; i++) {
		let k = 0;
		while (k < wanted.length && i + k < lines.length && lines[i + k]!.trim() === wanted[k]) k++;
		if (k > best.run) best = { at: i, run: k };
	}
	if (best.run > 0) {
		const fileLine = lines[best.at + best.run];
		return `Lines 1-${best.run} of old_text match lines ${best.at + 1}-${best.at + best.run} of ${rel}; line ${best.run + 1} differs. The file has: ${fileLine === undefined ? "(end of file)" : clip(fileLine.trim())} · old_text has: ${clip(wanted[best.run]!)}. Copy that line from the file, or end old_text before it.`;
	}
	const present = new Set(lines.map((line) => line.trim()));
	const real = wanted.filter((line) => line !== "");
	const found = real.filter((line) => present.has(line)).length;
	if (found === 0) return `None of the ${real.length} lines of old_text are in ${rel}; old_text must be text the file has now. To add new code, put an existing line next to where it goes as old text, then ${SEPARATOR}, then that line with the new code.`;
	return `${found} of ${real.length} lines of old_text are in ${rel}, but not starting at line 1 (${clip(wanted[0]!)}). Read the file again and copy the lines exactly.`;
}

/** Pure find-and-replace on LF text. Exact match first; else a whitespace-tolerant match that must be unique. */
export function planEditText(before: string, oldText: string, newText: string, replaceAll: boolean, rel: string): EditTextPlan {
	if (oldText.trim() === "") return { ok: false, text: "old_text is empty. Give the exact text to find. Nothing changed." };
	if (oldText === newText) return { ok: false, text: `The old and new text are the same, so this edit would change nothing in ${rel}. Put the changed lines after ${SEPARATOR}. Nothing changed.` };
	let count = 0;
	for (let at = before.indexOf(oldText); at !== -1; at = before.indexOf(oldText, at + oldText.length)) count++;
	const lineAt = (index: number) => before.slice(0, index).split("\n").length;
	const newLines = newText === "" ? 0 : newText.split("\n").length;
	if (count > 0) {
		if (count > 1 && !replaceAll) {
			return { ok: false, text: `old_text matches ${count} places in ${rel}. Nothing changed. Add more surrounding lines so it matches once, or set replace_all: true.` };
		}
		const first = before.indexOf(oldText);
		const after = replaceAll ? before.split(oldText).join(newText) : before.slice(0, first) + newText + before.slice(first + oldText.length);
		return { ok: true, after, count: replaceAll ? count : 1, tolerant: false, firstLine: lineAt(first), newLines };
	}
	// No exact match: compare line by line with leading and trailing whitespace ignored.
	const lines = before.split("\n");
	const wanted = oldText.split("\n").map((line) => line.trim());
	while (wanted.length > 0 && wanted[wanted.length - 1] === "") wanted.pop();
	while (wanted.length > 0 && wanted[0] === "") wanted.shift();
	const starts: number[] = [];
	for (let i = 0; i + wanted.length <= lines.length; i++) {
		if (wanted.every((line, k) => lines[i + k]!.trim() === line)) starts.push(i);
	}
	if (starts.length === 0) return { ok: false, text: `old_text was not found in ${rel}, even ignoring whitespace. Nothing changed. ${mismatchDetail(lines, wanted, rel)}` };
	if (starts.length > 1) return { ok: false, text: `old_text matches ${starts.length} places in ${rel} when whitespace is ignored. Nothing changed. Add more surrounding lines so it matches once.` };
	const i = starts[0]!;
	const out = [...lines.slice(0, i), ...(newText === "" ? [] : newText.split("\n")), ...lines.slice(i + wanted.length)];
	return { ok: true, after: out.join("\n"), count: 1, tolerant: true, firstLine: i + 1, newLines };
}

/** Names a compiler or checker says are not declared (Icarus, Verilator, generic wording). */
function undeclaredNames(text: string): string[] {
	const names = new Set<string>();
	for (const re of [/Unable to bind (?:wire\/reg\/memory|parameter) `([A-Za-z_][\w$]*)'/g, /Can't find definition of variable: '([A-Za-z_][\w$]*)'/g, /'([A-Za-z_][\w$]*)' (?:is )?(?:not declared|undeclared)/g, /undeclared identifier[: ]+'?([A-Za-z_][\w$]*)/gi]) {
		for (const m of text.matchAll(re)) names.add(m[1]!);
	}
	return [...names];
}

/** The lines of the first module's port list (module header to its closing );), numbered as read_file shows them. */
function portListLines(source: string): string[] {
	const lines = source.split("\n");
	const start = lines.findIndex((line) => /^\s*module\s+[A-Za-z_]/.test(line) || /^\s*port\s*\(/i.test(line));
	if (start === -1) return [];
	let end = start;
	while (end < lines.length - 1 && end - start < 60 && !/\)\s*;/.test(blank(lines[end]!))) end++;
	return numbered(lines.slice(start, end + 1), start + 1);
}

/**
 * RV4d: a ready call is offered only when its result passes the guards the session applies to the same edit (HDL
 * structure, Python block structure, the design compile check). Otherwise the refusal says why instead, and for a name the
 * file does not declare, that the declaration comes first, with the current port list and its line numbers.
 */
export async function checkedOffer(rel: string, before: string, offer: Offer, ctx: ToolContext): Promise<string> {
	const plan = planEditText(before, offer.oldText, offer.newText, false, rel);
	if (!plan.ok) return offer.head;
	const after = /\.(v|sv|vh|svh)$/i.test(rel) ? autofixVerilog(plan.after).text : plan.after;
	const planned = { path: rel, before, after, isNew: false };
	const problem = hdlContentRefusal(rel, after, ctx, "edit_text")
		?? pythonStructureRefusal(planned, false)
		?? (ctx.commands?.compile?.length && /\.s?v$/i.test(rel) ? await sectionCompileRegression(ctx, planned, undefined, false, true) : undefined);
	if (!problem) return offer.text;
	const missing = undeclaredNames(problem);
	const first = offer.newText.split("\n").find((line) => line.trim() !== "")?.trim() ?? "";
	if (missing.length) {
		const names = missing.map((name) => `\`${name}\``).join(", ");
		const ports = portListLines(before);
		return `${offer.head}\nNo ready call is offered: the change to "${first}" uses ${names}, which ${rel} does not declare, so sent alone it would not compile. Add the declaration of ${names} first (for a port, in the port list), then send the change.${ports.length ? `\nThe port list now (lines ${/^\s*(\d+)\|/.exec(ports[0]!)![1]}-${/^\s*(\d+)\|/.exec(ports.at(-1)!)![1]}):\n${ports.join("\n")}` : ""}`;
	}
	return `${offer.head}\nNo ready call is offered: sent alone, the change to "${first}" would be refused: ${problem.split("\n")[0]}`;
}

export const editText: ToolSpec = {
	name: "edit_text",
	summary: "Find exact text in a file and replace it. Prefer this to replace_lines for small changes: no line numbers.",
	args: [
		{ name: "path", type: "string", required: true, help: "file to edit" },
		{ name: "replace_all", type: "string", required: false, help: "true to replace every match; default only one match is allowed" },
	],
	body: { help: `the exact old text, a line containing only ${SEPARATOR}, then the new text (leave it empty to delete the old text)` },
	async run(args, ctx) {
		const p = resolveInWorkspace(ctx.workspace, String(args.path ?? ""));
		if (!p.ok) return { ok: false, text: p.text };
		const refusal = protectedRefusal("edit_text", args, ctx);
		if (refusal) return { ok: false, text: refusal };
		const omitted = omittedContentRefusal(args.content, p.rel, "replacement text");
		if (omitted) return { ok: false, text: omitted };
		let raw: string;
		try {
			if ((await fs.stat(p.abs)).isDirectory()) return { ok: false, text: `${p.rel} is a folder, not a file.` };
			raw = await fs.readFile(p.abs, "utf8");
		} catch (err) {
			if (isNotFound(err)) return { ok: false, text: await notFoundText(ctx.workspace, p.rel) };
			return { ok: false, text: `Could not read ${p.rel}: ${(err as Error).message}` };
		}
		const crlf = /\r\n/.test(raw);
		const before = raw.replace(/\r\n?/g, "\n");
		const texts = editTexts(args, before);
		if (!texts.ok) return { ok: false, text: texts.offer ? await checkedOffer(p.rel, before, texts.offer, ctx) : texts.text };
		// A recovered edit always targets its one match.
		const replaceAll = !texts.recovered && (args.replace_all === (true as unknown) || /^(true|yes|1)$/i.test(String(args.replace_all ?? "")));
		const plan = planEditText(before, texts.oldText, texts.newText, replaceAll, p.rel);
		if (!plan.ok) return { ok: false, text: plan.text };

		const malformed = hdlContentRefusal(p.rel, plan.after, ctx, "edit_text");
		if (malformed) return { ok: false, text: malformed };
		const repaired = /\.(v|sv|vh|svh)$/i.test(p.rel) ? autofixVerilog(plan.after) : { text: plan.after, notes: [] };
		try {
			await writeWorkspaceText(ctx.workspace, p.rel, crlf ? repaired.text.replace(/\n/g, "\r\n") : repaired.text);
			noteWritten(ctx, p.rel);
		} catch (err) {
			return { ok: false, text: `Could not write ${p.rel}: ${(err as Error).message}` };
		}

		const next = splitLines(repaired.text);
		const first = Math.max(1, plan.firstLine - CONTEXT);
		const last = Math.min(next.length, plan.firstLine + Math.max(plan.newLines, 1) - 1 + CONTEXT);
		let echo = numbered(next.slice(first - 1, last), first);
		if (echo.length > ECHO_CAP) echo = [...echo.slice(0, 20), "...", ...echo.slice(-20)];
		// Line numbers after the first change are no longer what the model last saw.
		if (ctx.editViews?.get(p.rel)) recordEdit(ctx, p.rel, repaired.text, plan.firstLine, Math.max(plan.firstLine, next.length), texts.newText, [[first, last]]);
		const what = plan.count > 1 ? `${plan.count} places` : `line ${plan.firstLine}`;
		const head = `Replaced text at ${what} of ${p.rel}${plan.count > 1 ? ` (first at line ${plan.firstLine})` : ""}. File now has ${next.length} lines.`;
		const note = [
			...(texts.recovered === "dash-separator" ? [`Note: read your bare --- line as the ${SEPARATOR} line between old and new text. Use ${SEPARATOR} next time.`] : []),
			...(texts.recovered === "short-separator" ? [`Note: read your line of ${texts.separatorLength} equals signs as the ${SEPARATOR} line between old and new text. Use ${SEPARATOR} (7 equals signs) next time.`] : []),
			...(texts.recovered === "nested-call" ? [`Note: your text had another call (${texts.nestedCall}) before @end. That call was not run and none of its text was written; only the change before it was applied. Send each call on its own, ending with @end.`] : []),
			...(plan.tolerant ? ["Note: no exact match; matched one place ignoring leading/trailing whitespace on each line."] : []),
		];
		return { ok: true, text: [head, ...note, ...echo, ...repaired.notes, ...editHints(p.rel, before, repaired.text, ctx.ja, ctx.tclCheck)].join("\n") };
	},
};
