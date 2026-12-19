import * as fs from "node:fs/promises";
import type { ToolSpec } from "../types.ts";
import { resolveInWorkspace, writeWorkspaceText, notFoundText } from "./paths.ts";
import { recordEdit, staleRefusal } from "./edit_view.ts";
import { isNotFound, joinLines, lineNumber, numbered, splitLines } from "./util.ts";
import { protectedRefusal } from "./edit_policy.ts";
import { autofixVerilog } from "./autofix.ts";
import { hdlContentRefusal } from "./hdl_check.ts";
import { omittedContentRefusal } from "../omitted-content.ts";

const CONTEXT = 2;
const ECHO_CAP = 40;

export const replaceLines: ToolSpec = {
	name: "replace_lines",
	summary: "Replace lines from..to of a file (both included) with new text.",
	args: [
		{ name: "path", type: "string", required: true, help: "file to edit" },
		{ name: "from", type: "number", required: true, help: "first line to replace" },
		{ name: "to", type: "number", required: true, help: "last line to replace" },
	],
	body: { help: "the new lines; leave empty to delete the range" },
	async run(args, ctx) {
		const p = resolveInWorkspace(ctx.workspace, String(args.path ?? ""));
		if (!p.ok) return { ok: false, text: p.text };
		const refusal = protectedRefusal("replace_lines", args, ctx);
		if (refusal) return { ok: false, text: refusal };
		const omitted = omittedContentRefusal(args.content, p.rel, "replacement lines");
		if (omitted) return { ok: false, text: omitted };
		if (args.from === undefined) return { ok: false, text: "replace_lines needs from." };
		if (args.to === undefined) return { ok: false, text: "replace_lines needs to." };
		const f = lineNumber(args.from, "from");
		if (!f.ok) return { ok: false, text: f.text };
		const t = lineNumber(args.to, "to");
		if (!t.ok) return { ok: false, text: t.text };
		const from = f.value;
		const to = t.value;

		let lines: string[];
		let onDisk = "";
		try {
			if ((await fs.stat(p.abs)).isDirectory()) {
				return { ok: false, text: `${p.rel} is a folder, not a file.` };
			}
			onDisk = (await fs.readFile(p.abs, "utf8")).replace(/\r\n?/g, "\n");
			lines = splitLines(onDisk);
		} catch (err) {
			if (isNotFound(err)) return { ok: false, text: await notFoundText(ctx.workspace, p.rel) };
			return { ok: false, text: `Could not read ${p.rel}: ${(err as Error).message}` };
		}

		const count = lines.length;
		if (from > count) {
			return { ok: false, text: `${p.rel} has ${count} lines; from ${from} is past the end.` };
		}
		if (to > count) {
			return { ok: false, text: `${p.rel} has ${count} lines; to ${to} is past the end.` };
		}
		if (from > to) return { ok: false, text: `from ${from} is after to ${to}.` };

		const body = typeof args.content === "string" ? args.content : "";
		// The file changed outside this tool since our last edit: the recorded view says nothing about it.
		if (ctx.editViews?.get(p.rel) && ctx.editViews.get(p.rel)!.text !== onDisk) ctx.editViews.delete(p.rel);
		const stale = staleRefusal(ctx.editViews?.get(p.rel), p.rel, from, to, body, count);
		if (stale) return { ok: false, text: stale };
		const { added, combined, text: planned, notes } = planReplaceLines(onDisk, from, to, body, p.rel);
		const malformed = hdlContentRefusal(p.rel, combined, ctx, "replace_lines");
		if (malformed) return { ok: false, text: malformed };
		const repaired = { text: planned, notes };
		const next = splitLines(repaired.text);
		try {
			await writeWorkspaceText(ctx.workspace, p.rel, joinLines(next));
		} catch (err) {
			return { ok: false, text: `Could not write ${p.rel}: ${(err as Error).message}` };
		}

		const first = Math.max(1, from - CONTEXT);
		const last = Math.min(next.length, from + added.length - 1 + CONTEXT);
		let echo = numbered(next.slice(first - 1, last), first);
		if (echo.length > ECHO_CAP) echo = [...echo.slice(0, 20), "...", ...echo.slice(-20)];

		const nextText = joinLines(next);
		const shown: Array<[number, number]> = last - first + 1 > ECHO_CAP ? [[first, first + 19], [last - 19, last]] : [[first, last]];
		recordEdit(ctx, p.rel, nextText, from, to, body, shown);
		const head = `Replaced lines ${from}-${to} of ${p.rel} with ${added.length} lines. File now has ${next.length} lines.`;
		return { ok: true, text: [head, ...echo, ...repaired.notes].join("\n") };
	},
};

/**
 * The file text replace_lines writes, from the file's current LF text and a range already checked against it.
 * One planner for the approval preview and the write (REL2-QA12), so the approved diff is what lands on disk:
 * line assembly, reindentation, one final newline and the HDL constant repair. `combined` is the text before repair.
 */
export function planReplaceLines(onDisk: string, from: number, to: number, body: string, rel: string): { added: string[]; combined: string; text: string; notes: string[] } {
	const lines = splitLines(onDisk);
	const added = reindent(body === "" ? [] : splitLines(body.endsWith("\n") || body.endsWith("\r") ? body : body + "\n"), lines.slice(from - 1, to));
	const combined = joinLines([...lines.slice(0, from - 1), ...added, ...lines.slice(to)]);
	const repaired = /\.(v|sv|vh|svh)$/i.test(rel) ? autofixVerilog(combined) : { text: combined, notes: [] };
	return { added, combined, text: joinLines(splitLines(repaired.text)), notes: repaired.notes };
}

/**
 * Small models often send replacement lines with no leading whitespace. When the replaced lines were
 * indented and the new block's first non-blank line starts flush left, re-apply the first replaced
 * line's indentation to every non-blank new line; indentation inside the new block is kept relative.
 */
export function reindent(added: string[], replaced: string[]): string[] {
	const base = replaced.find((line) => line.trim() !== "")?.match(/^[ \t]*/)?.[0] ?? "";
	const first = added.find((line) => line.trim() !== "");
	if (base === "" || first === undefined || /^[ \t]/.test(first)) return added;
	return added.map((line) => (line.trim() === "" ? line : base + line));
}
