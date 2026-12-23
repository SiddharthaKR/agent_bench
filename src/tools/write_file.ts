import * as fs from "node:fs/promises";
import { editHints } from "./edit_hints.ts";
import type { ToolSpec } from "../types.ts";
import { noteWritten, resolveInWorkspace, writeWorkspaceText } from "./paths.ts";
import { joinLines, splitLines } from "./util.ts";
import { protectedRefusal } from "./edit_policy.ts";
import { autofixVerilog } from "./autofix.ts";
import { hdlContentRefusal } from "./hdl_check.ts";
import { lineNumbersNote, omittedContentRefusal, withoutCopiedLineNumbers } from "../omitted-content.ts";
import { readdirSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { blank } from "./hdl_check.ts";
import { looksLikeTestbench } from "./edit_policy.ts";
import { GENERATED_DIR, SKIP_DIRS } from "./paths.ts";
import { createHash } from "node:crypto";
import type { ToolContext } from "../types.ts";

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
		// RV4a: text copied with read_file's line numbers on every line is written without them; every other guard still runs.
		const unnumbered = withoutCopiedLineNumbers(args, p.rel);
		const content = String(unnumbered.args.content);
		const omitted = omittedContentRefusal(content, p.rel);
		if (omitted) return { ok: false, text: omitted };

		const malformed = hdlContentRefusal(p.rel, content, ctx);
		if (malformed) return { ok: false, text: malformed };

		const repaired = planWriteFile(p.rel, content);
		const lines = splitLines(repaired.text);
		let existed = true;
		try {
			const st = await fs.stat(p.abs);
			if (st.isDirectory()) return { ok: false, text: `${p.rel} is a folder, not a file.` };
		} catch {
			existed = false;
		}
		const previous = existed ? await fs.readFile(p.abs, "utf8") : undefined;
		const refused = writeRefusal(ctx, p.rel, previous, repaired.text, true);
		if (refused) return { ok: false, text: refused };
		try {
			await writeWorkspaceText(ctx.workspace, p.rel, joinLines(lines));
		} catch (err) {
			return { ok: false, text: `Could not write ${p.rel}: ${(err as Error).message}` };
		}
		noteWritten(ctx, p.rel);
		ctx.editViews?.delete(p.rel);
		return { ok: true, text: [`${existed ? "Wrote" : "Created"} ${p.rel}, ${lines.length} lines.`, ...(unnumbered.stripped ? [lineNumbersNote(unnumbered.stripped, ctx.ja)] : []), ...repaired.notes, ...editHints(p.rel, previous?.replace(/\r\n?/g, "\n"), joinLines(lines), ctx.ja, ctx.tclCheck)].join("\n") };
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

/** An import, include or library line: kept as written (spacing aside). */
const IMPORT = /^\s*(?:import\s+\S|from\s+\S+\s+import\b|#\s*include\b|`include\b|library\s+\w|use\s+[\w.]+\s*;|package\s+require\b|source\s+\S)/;
/** A license or copyright header line: kept as written (spacing aside), c6d8-s1 t08. */
const LICENSE = /\bSPDX-License-Identifier:|\bCopyright\b/i;
/** A declaration: kept by kind and name, whatever else its line says. */
const DECLARATION = /^\s*(module|macromodule|interface|program|entity|architecture|package|class|def|proc|function)\s+([A-Za-z_]\w*)/;
const PROSE = /\.(?:md|markdown|txt|rst|adoc|json|csv|log|rpt)$/i;

/**
 * RFSoC board t05/t08: write_file replaces the whole file, and a small model often sends only the part it changed. Refuses
 * a rewrite of an existing source file that loses one of its import, license or copyright lines or declarations; edit_text still removes
 * one on purpose.
 */
export function rewriteDropRefusal(rel: string, before: string, after: string): string | undefined {
	if (PROSE.test(rel)) return undefined;
	const flat = (line: string) => line.trim().replace(/\s+/g, " ");
	const kept = new Set(splitLines(after.replace(/\r\n?/g, "\n")).map(flat));
	const missing: string[] = [];
	for (const line of splitLines(before.replace(/\r\n?/g, "\n"))) {
		const declared = line.match(DECLARATION);
		const lost = declared
			? !new RegExp(`^\\s*${declared[1]}\\s+${declared[2]}\\b`, "m").test(after)
			: (IMPORT.test(line) || LICENSE.test(line)) && !kept.has(flat(line));
		const label = declared ? `${declared[1]} ${declared[2]}` : flat(line);
		if (lost && !missing.includes(label)) missing.push(label);
	}
	if (!missing.length) return undefined;
	const list = missing.slice(0, 6).map((line) => `"${line}"`).join(", ") + (missing.length > 6 ? `, and ${missing.length - 6} more` : "");
	return `Nothing was written to ${rel}. write_file replaces the whole file, and your text drops what the file has now: ${list}. Send the complete file with them kept, or change only part of it with edit_text. To remove them on purpose, use edit_text.`;
}

const warned = new WeakMap<object, Set<string>>();

/**
 * The rewrite and duplicate-module refusals warn once per turn. The same write sent again unchanged in that turn is the
 * model's deliberate choice and goes through (still shown for approval); without a turn scope they always refuse.
 * `record` is false for the approval preview, which must not count as the warning.
 */
export function writeRefusal(ctx: ToolContext, rel: string, before: string | undefined, after: string, record: boolean): string | undefined {
	const reason = before === undefined ? duplicateModuleRefusal(ctx.workspace, rel, after) : rewriteDropRefusal(rel, before, after);
	if (!reason || !ctx.warningScope) return reason;
	const key = rel + "\0" + createHash("sha256").update(after).digest("hex");
	const seen = warned.get(ctx.warningScope) ?? new Set<string>();
	if (seen.has(key)) return undefined;
	if (record) { seen.add(key); warned.set(ctx.warningScope, seen); }
	return `${reason} If this is what you mean, send the same write_file again unchanged and it will be written.`;
}

const DESIGN = /\.(?:v|sv)$/i;
const MODULE = /^\s*(?:module|macromodule)\s+([A-Za-z_]\w*)/gm;

/**
 * RFSoC board t03: a new design file that declares a module the project already defines elsewhere is a second copy; a check
 * run against it says nothing about the project's design. Benches (and their usual "tb" module) are exempt.
 */
export function duplicateModuleRefusal(workspace: string, rel: string, content: string): string | undefined {
	if (!DESIGN.test(rel) || looksLikeTestbench(rel)) return undefined;
	const names = new Set([...blank(content).matchAll(MODULE)].map((m) => m[1]!).filter((name) => name !== "tb"));
	if (!names.size) return undefined;
	let seen = 0;
	const walk = (abs: string, relDir: string): string | undefined => {
		let entries;
		try { entries = readdirSync(abs, { withFileTypes: true }); } catch { return undefined; }
		for (const entry of entries) {
			if (++seen > 5000) return undefined;
			const child = relDir ? `${relDir}/${entry.name}` : entry.name;
			if (entry.isDirectory()) {
				if (!SKIP_DIRS.has(entry.name.toLowerCase()) && !GENERATED_DIR.test(entry.name)) { const hit = walk(path.join(abs, entry.name), child); if (hit) return hit; }
			} else if (DESIGN.test(entry.name) && child !== rel && !looksLikeTestbench(child)) {
				let text: string;
				try { text = readFileSync(path.join(abs, entry.name), "utf8"); } catch { continue; }
				for (const m of blank(text).matchAll(MODULE)) if (names.has(m[1]!)) return `Nothing was written to ${rel}: module ${m[1]} is already defined in ${child}. Use that file (give its path to run_sim or compile) instead of writing a second copy; to change the design, edit ${child}.`;
			}
		}
		return undefined;
	};
	return walk(workspace, "");
}
