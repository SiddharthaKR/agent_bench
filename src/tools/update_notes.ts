import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { ToolSpec } from "../types.ts";
import { resolveInWorkspace } from "./paths.ts";
import { omittedContentRefusal } from "../omitted-content.ts";

export const NOTES_PATH = ".agentbench/NOTES.md";
export const MAX_NOTES_CHARS = 4000;

export function createUpdateNotesTool(toolLimit = MAX_NOTES_CHARS): ToolSpec {
	return {
		name: "update_notes",
		summary: `Replace .agentbench/NOTES.md with the given text (at most ${toolLimit} characters). Keep it short, state facts, decisions and open items, and update it at the end of a task.`,
		args: [],
		body: { help: `the complete new notes text (at most ${toolLimit} characters)` },
		async run(args, ctx) {
			if (typeof args.content !== "string") {
				return { ok: false, text: "update_notes needs the notes text after a --- line." };
			}
			const omitted = omittedContentRefusal(args.content, NOTES_PATH, "notes text");
			if (omitted) return { ok: false, text: omitted };
			const limit = ctx.notesLimit && ctx.notesLimit > 0 ? ctx.notesLimit : toolLimit;
			const text = args.content.replace(/\r\n?/g, "\n");
			if (text.length > limit) {
				return { ok: false, text: `Notes must be at most ${limit} characters (got ${text.length}).` };
			}
			const p = resolveInWorkspace(ctx.workspace, NOTES_PATH);
			if (!p.ok) return { ok: false, text: p.text };
			try {
				await fs.mkdir(path.dirname(p.abs), { recursive: true });
				await fs.writeFile(p.abs, text, "utf8");
			} catch (err) {
				return { ok: false, text: `Could not write ${NOTES_PATH}: ${(err as Error).message}` };
			}
			return { ok: true, text: `Updated ${NOTES_PATH} (${text.length} characters).` };
		},
	};
}

export const updateNotes: ToolSpec = createUpdateNotesTool(MAX_NOTES_CHARS);
