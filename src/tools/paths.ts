import { lstatSync, realpathSync } from "node:fs";
import { mkdir, open, stat } from "node:fs/promises";
import * as path from "node:path";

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
