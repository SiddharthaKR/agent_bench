import { lstatSync, realpathSync } from "node:fs";
import { mkdir, open, readdir, stat } from "node:fs/promises";
import * as path from "node:path";

/** Folders a project-wide scan skips. Vivado's generated folders (GENERATED_DIR) are searched only when named. */
export const SKIP_DIRS = new Set([".git", "node_modules", "dist", "build", ".build", ".xil"]);
/**
 * Vivado-generated folder names: <proj>.runs/.cache/.sim/.gen/.ip_user_files, and the block-design ipshared and
 * hw_handoff folders nested in .srcs or .gen. Matches whole folder names only, so authored .srcs, synth/, gen/,
 * ipshared_fifo/ and files such as top.gen.sv stay visible.
 */
export const GENERATED_DIR = /^(?:.*\.(?:runs|cache|sim|gen|ip_user_files)|ipshared|hw_handoff)$/i;

/** True when a workspace-relative path names a generated folder or lies inside one. */
export function inGeneratedDir(rel: string): boolean {
	return rel.split(/[\\/]/).some((part) => GENERATED_DIR.test(part));
}
const SUGGEST_MAX_FILES = 5000;

/**
 * REL3-A6 / C1: "File not found", naming up to three project files the path most likely meant (the same path under a
 * wrong prefix, the same name, the same stem, then a shared word of the name). It only names them: nothing is opened.
 */
export async function notFoundText(workspace: string, rel: string): Promise<string> {
	const wanted = rel.split("\\").join("/").replace(/^\.\//, "");
	const base = wanted.split("/").at(-1)!.toLowerCase();
	const stem = base.replace(/\.[^.]*$/, "");
	const words = stem.split(/[^a-z0-9]+/).filter((word) => word.length >= 3);
	const files: string[] = [];
	async function walk(abs: string, relDir: string): Promise<void> {
		let entries;
		try { entries = await readdir(abs, { withFileTypes: true }); } catch { return; }
		for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
			if (files.length >= SUGGEST_MAX_FILES) return;
			const child = relDir ? `${relDir}/${entry.name}` : entry.name;
			if (entry.isDirectory()) { if (!SKIP_DIRS.has(entry.name.toLowerCase()) && !GENERATED_DIR.test(entry.name)) await walk(path.join(abs, entry.name), child); }
			else if (entry.isFile()) files.push(child);
		}
	}
	await walk(workspace, "");
	const score = (file: string): number => {
		const name = file.split("/").at(-1)!.toLowerCase();
		const fileStem = name.replace(/\.[^.]*$/, "");
		if (wanted.includes("/") && wanted.toLowerCase().endsWith("/" + file.toLowerCase())) return 4;
		if (name === base) return 3;
		if (fileStem === stem) return 2;
		return words.some((word) => fileStem.includes(word)) ? 1 : 0;
	};
	const ranked = files.map((file) => ({ file, score: score(file) })).filter((c) => c.score > 0).sort((a, b) => b.score - a.score);
	const best = ranked[0]?.score ?? 0;
	const similar = ranked.filter((c) => c.score === best).slice(0, 3).map((c) => c.file);
	return similar.length ? `File not found: ${rel}. Similar files: ${similar.join(", ")}` : `File not found: ${rel}`;
}

export type PathResult = { ok: true; abs: string; rel: string } | { ok: false; text: string };

function inside(root: string, target: string): boolean {
	const relative = path.relative(root, target);
	return relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
}

// Resolve the existing prefix first. A dangling link must fail closed.
function canonicalPath(target: string): string {
	if (lstatSync(target, { throwIfNoEntry: false })) return realpathSync.native(target);
	const parent = path.dirname(target);
	if (parent === target) throw new Error("No existing parent directory.");
	return path.join(canonicalPath(parent), path.basename(target));
}

/** Resolves a model-supplied relative path inside the workspace, or says why not. */
export function resolveInWorkspace(workspace: string, relPath: string): PathResult {
	const raw = typeof relPath === "string" ? relPath.trim() : "";
	if (raw === "") return { ok: false, text: "The path is empty." };
	const slashed = raw.split("\\").join("/");
	if (slashed.startsWith("/") || /^[a-zA-Z]:/.test(slashed) || path.isAbsolute(raw)) {
		return { ok: false, text: `Use a path relative to the project folder, not ${slashed}.` };
	}
	const abs = path.resolve(workspace, slashed);
	const rel = path.relative(workspace, abs);
	if (!inside(workspace, abs)) {
		return { ok: false, text: `The path ${slashed} is outside the project folder.` };
	}
	try {
		const root = canonicalPath(path.resolve(workspace));
		const target = canonicalPath(abs);
		if (inside(root, target)) return { ok: true, abs: target, rel: (rel || ".").split(path.sep).join("/") };
		return { ok: false, text: `The path ${slashed} is outside the project folder.` };
	} catch (error) {
		return { ok: false, text: `Cannot resolve ${slashed}: ${(error as Error).message}` };
	}
}

/** RV1b: records a file a tool wrote in this session, so later advice can tell the agent's files from the user's. */
export function noteWritten(ctx: { writtenFiles?: Set<string> }, rel: string): void {
	ctx.writtenFiles?.add(rel.split("\\").join("/"));
}

export async function writeWorkspaceText(workspace: string, relative: string, text: string): Promise<void> {
	const root = realpathSync.native(workspace);
	const checked = () => {
		const result = resolveInWorkspace(root, relative);
		if (!result.ok) throw new Error(result.text);
		return result.abs;
	};
	await mkdir(path.dirname(checked()), { recursive: true });
	// Open without truncating. Verify that the checked path still identifies this
	// handle before changing any bytes, even if a link changed during open.
	const target = checked();
	const handle = await open(target, "r+").catch(error => {
		if (error.code !== "ENOENT") throw error;
		return open(checked(), "wx+");
	});
	try {
		const opened = await handle.stat({ bigint: true });
		const current = await stat(checked(), { bigint: true });
		if (opened.dev !== current.dev || opened.ino !== current.ino || checked() !== target) {
			throw new Error("The project path changed while opening the file.");
		}
		await handle.truncate(0);
		await handle.writeFile(text, "utf8");
	} finally { await handle.close(); }
}
