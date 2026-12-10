import * as fs from "node:fs/promises";
import type { ToolSpec } from "../types.ts";
import { resolveInWorkspace, writeWorkspaceText } from "./paths.ts";
import { joinLines, splitLines } from "./util.ts";
import { protectedRefusal } from "./edit_policy.ts";
import { autofixVerilog } from "./autofix.ts";
import { hdlContentRefusal } from "./hdl_check.ts";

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
		// Older calls in the context show a placeholder instead of their text; a model sometimes copies it.
		if (/^\s*\(file text omitted; the current file is on disk\)\s*$/.test(args.content)) {
			return { ok: false, text: `That is a placeholder from an earlier call, not file text. Read ${p.rel} and send the complete file contents.` };
		}

		const malformed = hdlContentRefusal(p.rel, args.content, ctx);
		if (malformed) return { ok: false, text: malformed };

		// Collapse trailing blank lines so the file ends in exactly one newline.
		const repaired = /\.(v|sv|vh|svh)$/i.test(p.rel) ? autofixVerilog(args.content) : { text: args.content, notes: [] };
		const lines = splitLines(repaired.text.replace(/\r\n?/g, "\n").replace(/\n+$/, "\n"));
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
