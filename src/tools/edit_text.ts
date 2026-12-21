import * as fs from "node:fs/promises";
import type { ToolSpec } from "../types.ts";
import { resolveInWorkspace, writeWorkspaceText, notFoundText } from "./paths.ts";
import { recordEdit } from "./edit_view.ts";
import { isNotFound, numbered, splitLines } from "./util.ts";
import { protectedRefusal } from "./edit_policy.ts";
import { autofixVerilog } from "./autofix.ts";
import { hdlContentRefusal } from "./hdl_check.ts";
import { omittedContentRefusal } from "../omitted-content.ts";

const CONTEXT = 2;
const ECHO_CAP = 40;
/** In the body, this line separates the text to find from the text to put in its place. */
export const SEPARATOR = "=======";

export type EditTextPlan =
	| { ok: true; after: string; count: number; tolerant: boolean; firstLine: number; newLines: number }
	| { ok: false; text: string };

/** Old and new text from the arguments, or from the body: old text, a line of =======, new text. */
export function editTexts(args: Record<string, unknown>): { ok: true; oldText: string; newText: string } | { ok: false; text: string } {
	if (typeof args.old_text === "string") {
		return { ok: true, oldText: args.old_text.replace(/\r\n?/g, "\n"), newText: typeof args.new_text === "string" ? args.new_text.replace(/\r\n?/g, "\n") : "" };
	}
	const body = typeof args.content === "string" ? args.content.replace(/\r\n?/g, "\n") : "";
	const lines = body.split("\n");
	// Models often miscount the equals signs; accept any line of 5 or more.
	const at = lines.findIndex((line) => /^={5,}$/.test(line.trim()));
	if (at === -1) {
		// A short line of = is reported, never used: it may be a Markdown heading underline meant as text.
		const short = lines.findIndex((line) => /^={2,4}$/.test(line.trim()));
		const hint = short === -1 ? "" : ` Your text has ${lines[short]!.trim().length} equals signs on line ${short + 1}; the separator line is exactly ${SEPARATOR} (7).`;
		return { ok: false, text: `edit_text needs the text to find, then a line ${SEPARATOR}, then the new text, after the --- line.${hint} Nothing changed.` };
	}
	// Models sometimes wrap the edit in merge-conflict markers; drop a leading <<<<< and trailing >>>>> line.
	const before = lines.slice(0, at);
	const after = lines.slice(at + 1);
	if (/^<{5,}/.test(before[0]?.trim() ?? "")) before.shift();
	while (after.length && after[after.length - 1]?.trim() === "") after.pop();
	if (/^>{5,}/.test(after[after.length - 1]?.trim() ?? "")) after.pop();
	return { ok: true, oldText: before.join("\n"), newText: after.join("\n") };
}

/** Pure find-and-replace on LF text. Exact match first; else a whitespace-tolerant match that must be unique. */
export function planEditText(before: string, oldText: string, newText: string, replaceAll: boolean, rel: string): EditTextPlan {
	if (oldText.trim() === "") return { ok: false, text: "old_text is empty. Give the exact text to find. Nothing changed." };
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
	if (starts.length === 0) return { ok: false, text: `old_text was not found in ${rel}, even ignoring whitespace. Nothing changed. Read the file again and copy the lines exactly.` };
	if (starts.length > 1) return { ok: false, text: `old_text matches ${starts.length} places in ${rel} when whitespace is ignored. Nothing changed. Add more surrounding lines so it matches once.` };
	const i = starts[0]!;
	const out = [...lines.slice(0, i), ...(newText === "" ? [] : newText.split("\n")), ...lines.slice(i + wanted.length)];
	return { ok: true, after: out.join("\n"), count: 1, tolerant: true, firstLine: i + 1, newLines };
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
		const texts = editTexts(args);
		if (!texts.ok) return { ok: false, text: texts.text };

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
		const replaceAll = args.replace_all === (true as unknown) || /^(true|yes|1)$/i.test(String(args.replace_all ?? ""));
		const plan = planEditText(before, texts.oldText, texts.newText, replaceAll, p.rel);
		if (!plan.ok) return { ok: false, text: plan.text };

		const malformed = hdlContentRefusal(p.rel, plan.after, ctx, "edit_text");
		if (malformed) return { ok: false, text: malformed };
		const repaired = /\.(v|sv|vh|svh)$/i.test(p.rel) ? autofixVerilog(plan.after) : { text: plan.after, notes: [] };
		try {
			await writeWorkspaceText(ctx.workspace, p.rel, crlf ? repaired.text.replace(/\n/g, "\r\n") : repaired.text);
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
		const note = plan.tolerant ? ["Note: no exact match; matched one place ignoring leading/trailing whitespace on each line."] : [];
		return { ok: true, text: [head, ...note, ...echo, ...repaired.notes].join("\n") };
	},
};
