import { readFile } from "node:fs/promises";
import { resolveInWorkspace } from "./paths.ts";
import { splitLines } from "./util.ts";
import type { ToolContext } from "../types.ts";

export type ProtectedContext = ToolContext & { protect?: string[]; noTestbench?: boolean; factoryOutputs?: string[] };

/** Sent when a run whose task does not ask for a testbench tries to write one. */
export const NO_TESTBENCH = "The task does not ask for a testbench, so do not write one. A testbench of your own with a wrong expected value damages a correct design. Check the design with compile; when it compiles and matches the spec line by line, finish with a short summary.";

export function looksLikeTestbench(rel: string): boolean {
	const name = (rel.split("/").at(-1) ?? "").toLowerCase();
	// This guard is for HDL evaluation testbenches. Ordinary software tests
	// under test/ (for example *.test.js) must stay writable.
	if (!/\.(?:v|sv|vh|svh|vhd|vhdl)$/i.test(name)) return false;
	return /(?:^|\/)(?:tb|test|tests|testbench|sim)\//i.test(rel) || /^(?:tb_.*|tb\..*|.*_tb\.[^.]*|testbench.*|.*_testbench\.[^.]*|.*_test\.[^.]*|test_.*)$/.test(name);
}

/** True when the task text asks for a testbench or names one to simulate. */
export function taskWantsTestbench(task: string): boolean {
	// A prohibition mentions the same words as a request. Remove a short
	// negative clause first, while leaving a later "run simulation" request.
	const positive = task.replace(/\b(?:do not|don't|never|must not)\b[^.!?\n]{0,80}(?:test\s?-?bench|\btb\b|\btb[_\/]|_tb\b)/gi, "");
	return /test\s?-?bench|\btb\b|\btb[_\/]|_tb\b|run_sim|simulat/i.test(positive);
}

export function protectedRefusal(tool: string, args: Record<string, unknown>, ctx: ProtectedContext): string | undefined {
	if (tool !== "write_file" && tool !== "replace_lines") return undefined;
	const resolved = resolveInWorkspace(ctx.workspace, String(args.path ?? ""));
	if (!resolved.ok) return undefined;
	const fold = (value: string) => process.platform === "win32" ? value.toLowerCase() : value;
	const target = fold(resolved.rel);
	if (ctx.factoryOutputs && !ctx.factoryOutputs.some(name => fold(name) === target)) return `Factory step cannot edit undeclared output ${resolved.rel}.`;
	for (const entry of ctx.protect ?? []) {
		const given = resolveInWorkspace(ctx.workspace, entry);
		if (!given.ok) continue;
		const name = fold(given.rel);
		const folder = /[\\/]\s*$/.test(entry);
		if (target !== name && !(folder && (name === "." || target.startsWith(`${name}/`)))) continue;
		const testbench = /(?:^|\/)tb\//i.test(resolved.rel) || /^(?:tb_.*|.*_tb\.[^.]*)$/i.test(resolved.rel.split("/").at(-1) ?? "");
		return `${resolved.rel} is given and must not be changed.${testbench ? " Fix the design instead, and run run_sim with this file." : ""}`;
	}
	if (ctx.noTestbench && looksLikeTestbench(resolved.rel)) return NO_TESTBENCH;
	return undefined;
}

export async function smallFileRefusal(tool: string, args: Record<string, unknown>, workspace: string, limit = 0): Promise<string | undefined> {
	if (tool !== "replace_lines" || limit <= 0) return undefined;
	const resolved = resolveInWorkspace(workspace, String(args.path ?? ""));
	if (!resolved.ok) return undefined;
	// Only small HDL files: rewriting a whole module helped small models; for docs, scripts and data it only wastes turns.
	if (!/\.(v|sv|vh|svh)$/i.test(resolved.rel)) return undefined;
	try {
		const count = splitLines(await readFile(resolved.abs, "utf8")).length;
		if (count <= limit) return `${resolved.rel} has ${count} lines. For a file this small, read it and rewrite the whole file with write_file.`;
	} catch { /* The tool reports unreadable files. */ }
	return undefined;
}
