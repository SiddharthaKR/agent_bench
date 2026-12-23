import { readFile } from "node:fs/promises";
import type { ToolContext } from "../types.ts";
import { autofixVerilog } from "./autofix.ts";
import { resolveInWorkspace } from "./paths.ts";
import { planTbChecks } from "./tb_checks.ts";
import { planTbSkeleton } from "./tb_skeleton.ts";
import { MAX_NOTES_CHARS, NOTES_PATH } from "./update_notes.ts";
import { editTexts, planEditText } from "./edit_text.ts";
import { omittedContentRefusal, withoutCopiedLineNumbers } from "../omitted-content.ts";
import { planReplaceLines, separatorRefusal } from "./replace_lines.ts";
import { planWriteFile, writeRefusal } from "./write_file.ts";
import { staleRefusal } from "./edit_view.ts";
import { splitLines } from "./util.ts";

/** Tools that write project files. One list for approval, checkpoint and evidence. */
export const FILE_EDIT_TOOLS: ReadonlySet<string> = new Set(["write_file", "replace_lines", "edit_text", "update_notes", "tb_checks", "tb_skeleton"]);

/** One file a call will write. */
export interface PlannedFile {
	path: string;
	before: string;
	after: string;
	isNew: boolean;
}

/**
 * Works out, without writing, every file a call would change. Each tool's own planner builds `after`, so the
 * approved preview is exactly what the tool writes (with LF line endings; edit_text keeps a CRLF file's endings). The first entry is the file shown for approval;
 * later entries are helper files the tool also creates. Null when the tool itself will report an error.
 */
export async function planFileChanges(tool: string, args: Record<string, unknown>, ctx: ToolContext, notesLimit = MAX_NOTES_CHARS): Promise<PlannedFile[] | null> {
	if (tool === "tb_checks") {
		const plan = await planTbChecks(args, ctx);
		return plan.ok ? [{ path: plan.rel, before: plan.before, after: plan.after, isNew: false }] : null;
	}
	if (tool === "tb_skeleton") {
		const plan = await planTbSkeleton(args, ctx);
		return plan.ok ? [{ path: plan.rel, before: "", after: plan.content, isNew: true }, ...(plan.helper ? [{ path: plan.helper.rel, before: "", after: plan.helper.content, isNew: true }] : [])] : null;
	}
	if (tool === "update_notes" && (typeof args.content !== "string" || args.content.replace(/\r\n?/g, "\n").length > notesLimit)) return null;
	const resolved = resolveInWorkspace(ctx.workspace, tool === "update_notes" ? NOTES_PATH : String(args.path ?? ""));
	if (!resolved.ok) return null;
	// RV4a: the preview strips copied line numbers exactly as write_file and replace_lines do, so it shows what is written.
	if (tool === "write_file" || tool === "replace_lines") args = withoutCopiedLineNumbers(args, resolved.rel).args;
	if (omittedContentRefusal(args.content, resolved.rel)) return null;
	let before = "";
	let isNew = false;
	try {
		before = (await readFile(resolved.abs, "utf8")).replace(/\r\n?/g, "\n");
	} catch {
		isNew = true;
	}
	const text = typeof args.content === "string" ? args.content.replace(/\r\n?/g, "\n") : "";
	const repair = (value: string) => /\.(v|sv|vh|svh)$/i.test(resolved.rel) ? autofixVerilog(value).text : value;
	if (tool === "update_notes") return [{ path: resolved.rel, before, after: text, isNew }];
	if (tool === "write_file") {
		if (typeof args.content !== "string") return null;
		const after = planWriteFile(resolved.rel, args.content).text;
		return writeRefusal(ctx, resolved.rel, isNew ? undefined : before, after, false) ? null : [{ path: resolved.rel, before, after, isNew }];
	}
	if (isNew) return null;
	if (tool === "edit_text") {
		const texts = editTexts(args, before);
		if (!texts.ok) return null;
		const plan = planEditText(before, texts.oldText, texts.newText, !texts.recovered && /^(true|yes|1)$/i.test(String(args.replace_all ?? "")), resolved.rel);
		return plan.ok ? [{ path: resolved.rel, before, after: repair(plan.after), isNew: false }] : null;
	}
	const count = splitLines(before).length;
	const from = Number(args.from);
	const to = Number(args.to);
	if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from || to > count) return null;
	if (separatorRefusal(args.content, resolved.rel, from, to)) return null;
	const body = typeof args.content === "string" ? args.content : "";
	const view = ctx.editViews?.get(resolved.rel);
	if (view && view.text === before && staleRefusal(view, resolved.rel, from, to, body, count)) return null;
	return [{ path: resolved.rel, before, after: planReplaceLines(before, from, to, body, resolved.rel).text, isNew: false }];
}

/** Contents of each path now, null when absent. Take one before a call and pass it to changedSince after. */
export async function snapshotFiles(ctx: Pick<ToolContext, "workspace">, paths: readonly string[]): Promise<Map<string, string | null>> {
	const out = new Map<string, string | null>();
	for (const rel of paths) {
		const resolved = resolveInWorkspace(ctx.workspace, rel);
		out.set(rel, resolved.ok ? await readFile(resolved.abs, "utf8").catch(() => null) : null);
	}
	return out;
}

/** Paths in the snapshot whose contents differ now: the files the call actually changed, even if it then reported an error. */
export async function changedSince(ctx: Pick<ToolContext, "workspace">, before: ReadonlyMap<string, string | null>): Promise<string[]> {
	const now = await snapshotFiles(ctx, [...before.keys()]);
	return [...before].filter(([rel, text]) => now.get(rel) !== text).map(([rel]) => rel);
}
