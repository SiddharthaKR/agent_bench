import { readdir } from "node:fs/promises";
import path from "node:path";
import type { ToolContext } from "../types.ts";
import { compileFiles } from "./compile.ts";
import { looksLikeTestbench } from "./edit_policy.ts";
import { resolveInWorkspace } from "./paths.ts";

const EDIT_TOOLS = new Set(["write_file", "replace_lines", "tb_skeleton", "tb_checks", "regmap_generate"]);
const SKIP_DIRS = new Set([".build", ".git", ".agentbench", "node_modules", "runs", "build", "out", "dist"]);
const MAX_FILES = 200;

async function collectDesignFiles(workspace: string): Promise<string[]> {
	const files: string[] = [];
	async function walk(dir: string, relDir: string): Promise<void> {
		if (files.length >= MAX_FILES) return;
		let entries;
		try {
			entries = await readdir(dir, { withFileTypes: true });
		} catch {
			return;
		}
		entries.sort((a, b) => a.name.localeCompare(b.name));
		for (const entry of entries) {
			if (files.length >= MAX_FILES) break;
			if (entry.isDirectory()) {
				if (SKIP_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
				await walk(path.join(dir, entry.name), relDir ? `${relDir}/${entry.name}` : entry.name);
			} else if (entry.isFile() && /\.(?:v|sv)$/i.test(entry.name)) {
				const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
				if (!looksLikeTestbench(rel)) files.push(rel);
			}
		}
	}
	await walk(workspace, "");
	return files;
}

export interface EditCompileResult {
	ok: boolean;
	text: string;
	compiledFiles: string[];
}

/** Runs the project compile on design files after saving a Verilog/SystemVerilog/header file. */
export async function compileAfterEdit(
	toolName: string,
	args: Record<string, unknown>,
	isError: boolean,
	ctx: ToolContext & { smallFileLines?: number },
): Promise<EditCompileResult | undefined> {
	if (isError || !EDIT_TOOLS.has(toolName) || !ctx.commands?.compile?.length) return undefined;
	const rawPath = String(args.path ?? args.out ?? "").trim();
	if (!rawPath) return undefined;
	const resolved = resolveInWorkspace(ctx.workspace, rawPath);
	if (!resolved.ok || !/\.(?:v|sv|vh|svh)$/i.test(resolved.rel)) return undefined;

	const designs = await collectDesignFiles(ctx.workspace);
	if (designs.length === 0) return undefined;

	const checked = await compileFiles(designs, ctx);
	return {
		ok: checked.ok,
		text: checked.ok ? "Compile: PASS" : `Compile: FAIL\n${checked.text}`,
		compiledFiles: checked.ok ? [...new Set([...designs, resolved.rel])] : [],
	};
}
