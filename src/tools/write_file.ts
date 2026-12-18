import * as fs from "node:fs/promises";
import type { ToolSpec } from "../types.ts";
import { resolveInWorkspace, writeWorkspaceText } from "./paths.ts";
import { joinLines, splitLines } from "./util.ts";
import { protectedRefusal } from "./edit_policy.ts";
import { autofixVerilog } from "./autofix.ts";
import { hdlContentRefusal } from "./hdl_check.ts";
import { omittedContentRefusal } from "../omitted-content.ts";

export const writeFile: ToolSpec = {
	name: "write_file",
	summary: "Create a file or replace its whole contents.",
	args: [{ name: "path", type: "string", required: true, help: "file to write" }],
	body: { help: "the complete new file contents" },
	async run(args, ctx) {
		const p = resolveInWorkspace(ctx.workspace, String(args.path ?? ""));
		if (!p.ok) return { ok: false, text: p.text };
		const refusal = protectedRefusal("write_file", args, ctx);
		if (refusal) return { ok: false, text: refusal };
		if (typeof args.content !== "string") {
			return { ok: false, text: "write_file needs the file contents after a --- line." };
		}
		const omitted = omittedContentRefusal(args.content, p.rel);
		if (omitted) return { ok: false, text: omitted };

		const malformed = hdlContentRefusal(p.rel, args.content, ctx);
		if (malformed) return { ok: false, text: malformed };

		const repaired = planWriteFile(p.rel, args.content);
		const lines = splitLines(repaired.text);
		let existed = true;
		try {
			const st = await fs.stat(p.abs);
			if (st.isDirectory()) return { ok: false, text: `${p.rel} is a folder, not a file.` };
		} catch {
			existed = false;
		}
		try {
			await writeWorkspaceText(ctx.workspace, p.rel, joinLines(lines));
		} catch (err) {
			return { ok: false, text: `Could not write ${p.rel}: ${(err as Error).message}` };
		}
		ctx.editViews?.delete(p.rel);
		return { ok: true, text: [`${existed ? "Wrote" : "Created"} ${p.rel}, ${lines.length} lines.`, ...repaired.notes].join("\n") };
	},
};

/**
 * The file text write_file writes: the HDL constant repair, LF endings and exactly one final newline
 * (trailing blank lines collapsed). Shared by the approval preview and the write (REL2-QA12).
 */
export function planWriteFile(rel: string, content: string): { text: string; notes: string[] } {
	const repaired = /\.(v|sv|vh|svh)$/i.test(rel) ? autofixVerilog(content) : { text: content, notes: [] };
	return { text: joinLines(splitLines(repaired.text.replace(/\r\n?/g, "\n").replace(/\n+$/, "\n"))), notes: repaired.notes };
}
