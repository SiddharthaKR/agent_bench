import { realpathSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { ServerResponse } from "node:http";
import type { TreeNode } from "../shared/api.ts";
import { resolveInWorkspace, writeWorkspaceText } from "../tools/paths.ts";
import { HttpError, stringField } from "./responses.ts";

const skipped = new Set([".git", "node_modules", ".build", "runs", "__pycache__", "dist"]);

export async function projectFolder(value: unknown): Promise<string> {
	const folder = stringField(value, "Folder");
	if (!path.isAbsolute(folder)) throw new HttpError(400, "Folder must be an absolute path.");
	try {
		if ((await fs.stat(folder)).isDirectory()) return folder;
	} catch (error) {
		if (!isMissing(error)) throw error;
	}
	throw new HttpError(400, `The folder ${folder} does not exist. Choose another folder in the Files panel.`);
}

export function isMissing(error: unknown): boolean {
	return typeof error === "object" && error !== null && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR");
}

function samePath(a: string, b: string): boolean {
	return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function resolveHiddenPath(hiddenFile?: string): string | null {
	if (!hiddenFile) return null;
	try {
		return realpathSync.native(hiddenFile);
	} catch (error) {
		if (isMissing(error)) return null;
		throw error;
	}
}

export async function readTree(folder: string, hiddenFile?: string): Promise<TreeNode[]> {
	const hiddenReal = resolveHiddenPath(hiddenFile);
	let count = 0;
	async function walk(relative: string, depth: number): Promise<TreeNode[]> {
		if (depth >= 8 || count >= 5000) return [];
		const dirPath = path.join(folder, relative);
		const dirReal = hiddenReal ? realpathSync.native(dirPath) : "";
		const entries = (await fs.readdir(dirPath, { withFileTypes: true }))
			.filter((entry) => !skipped.has(entry.name) && !entry.isSymbolicLink() && (entry.isDirectory() || entry.isFile()))
			.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
		const nodes: TreeNode[] = [];
		for (const entry of entries) {
			if (count >= 5000) break;
			if (hiddenReal && entry.isFile() && samePath(path.join(dirReal, entry.name), hiddenReal)) continue;
			count++;
			const rel = relative ? `${relative}/${entry.name}` : entry.name;
			const node: TreeNode = { name: entry.name, path: rel };
			if (entry.isDirectory()) node.children = await walk(rel, depth + 1);
			nodes.push(node);
		}
		return nodes;
	}
	return walk("", 0);
}

export function filePath(folder: string, value: unknown): { abs: string; rel: string } {
	const result = resolveInWorkspace(folder, typeof value === "string" ? value : "");
	if (!result.ok) throw new HttpError(400, result.text);
	return result;
}

const rawImageTypes: Record<string, string> = {
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".webp": "image/webp",
	".svg": "image/svg+xml",
};

const MAX_RAW_FILE_BYTES = 20 * 1024 * 1024;

export async function readRawFile(folder: string, value: unknown, hiddenFile?: string): Promise<{ bytes: Buffer; contentType: string; isSvg: boolean; size: number; modified: Date }> {
	const target = filePath(folder, value);
	const hiddenReal = resolveHiddenPath(hiddenFile);
	if (hiddenReal && samePath(target.abs, hiddenReal)) throw new HttpError(404, `File not found: ${String(value)}`);
	try {
		const handle = await fs.open(target.abs, "r");
		try {
			const stat = await handle.stat();
			if (!stat.isFile()) throw new HttpError(400, `${String(value)} is not a file.`);
			if (stat.size > MAX_RAW_FILE_BYTES) throw new HttpError(400, "File is larger than 20 MB.");
			const bytes = await handle.readFile();
			if (bytes.length > MAX_RAW_FILE_BYTES) throw new HttpError(400, "File is larger than 20 MB.");
			const ext = path.extname(target.abs).toLowerCase();
			return {
				bytes,
				contentType: rawImageTypes[ext] ?? "application/octet-stream",
				isSvg: ext === ".svg",
				size: bytes.length,
				modified: stat.mtime,
			};
		} finally { await handle.close(); }
	} catch (error) {
		if (isMissing(error)) throw new HttpError(404, `File not found: ${String(value)}`);
		throw error;
	}
}

export async function readText(folder: string, value: unknown, hiddenFile?: string): Promise<{ text: string }> {
	const target = filePath(folder, value);
	const hiddenReal = resolveHiddenPath(hiddenFile);
	if (hiddenReal && samePath(target.abs, hiddenReal)) throw new HttpError(404, `File not found: ${String(value)}`);
	const notText = () => new HttpError(400, `${String(value)} is not a text file the editor can open.`);
	try {
		const handle = await fs.open(target.abs, "r");
		try {
			const stat = await handle.stat();
			if (!stat.isFile() || stat.size > 2 * 1024 * 1024) throw notText();
			const bytes = await handle.readFile();
			if (bytes.length > 2 * 1024 * 1024 || bytes.includes(0)) throw notText();
			return { text: bytes.toString("utf8").replace(/\r\n/g, "\n") };
		} finally { await handle.close(); }
	} catch (error) {
		if (isMissing(error)) throw new HttpError(404, `File not found: ${String(value)}`);
		throw error;
	}
}

export interface SearchMatch {
	file: string;
	line: number;
	text: string;
}

export async function searchFiles(folder: string, query: string, isRegex: boolean, hiddenFile?: string): Promise<SearchMatch[]> {
	const hiddenReal = resolveHiddenPath(hiddenFile);
	let pattern: RegExp | null = null;
	if (isRegex) {
		try { pattern = new RegExp(query); }
		catch { throw new HttpError(400, "Invalid regular expression."); }
	}
	const matches: SearchMatch[] = [];
	const maxMatches = 500;
	async function walk(relative: string, depth: number): Promise<void> {
		if (depth >= 8 || matches.length >= maxMatches) return;
		const entries = (await fs.readdir(path.join(folder, relative), { withFileTypes: true }))
			.filter((entry) => !skipped.has(entry.name) && !entry.isSymbolicLink() && (entry.isDirectory() || entry.isFile()))
			.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
		for (const entry of entries) {
			if (matches.length >= maxMatches) break;
			const rel = relative ? `${relative}/${entry.name}` : entry.name;
			if (entry.isDirectory()) {
				await walk(rel, depth + 1);
				continue;
			}
			const check = resolveInWorkspace(folder, rel);
			if (!check.ok) continue;
			if (hiddenReal && samePath(check.abs, hiddenReal)) continue;
			try {
				const stat = await fs.stat(check.abs);
				if (!stat.isFile() || stat.size > 2 * 1024 * 1024) continue;
				const bytes = await fs.readFile(check.abs);
				if (bytes.length > 2 * 1024 * 1024 || bytes.includes(0)) continue;
				const lines = bytes.toString("utf8").replace(/\r\n/g, "\n").split("\n");
				for (let i = 0; i < lines.length && matches.length < maxMatches; i++) {
					const line = lines[i]!;
					if (pattern ? pattern.test(line) : line.includes(query)) {
						matches.push({ file: rel, line: i + 1, text: line.trim().slice(0, 200) });
					}
				}
			} catch {
				// Skip unreadable or vanished files during search.
			}
		}
	}
	await walk("", 0);
	return matches;
}

export async function writeText(folder: string, value: unknown, text: unknown, hiddenFile?: string): Promise<void> {
	const target = filePath(folder, value);
	const hiddenReal = resolveHiddenPath(hiddenFile);
	if (hiddenReal && samePath(target.abs, hiddenReal)) throw new HttpError(403, `Cannot overwrite ${String(value)}.`);
	if (typeof text !== "string") throw new HttpError(400, "Text must be a string.");
	await writeWorkspaceText(folder, target.rel, text);
}

/** A path inside the project that a tree action may change: never the folder itself or the hidden settings file. */
function changeablePath(folder: string, value: unknown, hiddenFile?: string): { abs: string; rel: string } {
	const target = filePath(folder, value);
	if (target.rel === ".") throw new HttpError(400, "Choose a file or folder inside the project.");
	const hiddenReal = resolveHiddenPath(hiddenFile);
	if (hiddenReal && samePath(target.abs, hiddenReal)) throw new HttpError(403, `Cannot change ${String(value)}.`);
	return target;
}

async function exists(abs: string): Promise<boolean> {
	try { await fs.lstat(abs); return true; } catch (error) { if (isMissing(error)) return false; throw error; }
}

/** Creates an empty file or a folder, like New File / New Folder in an editor. Refuses to replace anything. */
export async function createEntry(folder: string, value: unknown, directory: boolean, hiddenFile?: string): Promise<{ path: string }> {
	const target = changeablePath(folder, value, hiddenFile);
	if (await exists(target.abs)) throw new HttpError(409, `${target.rel} already exists.`);
	await fs.mkdir(directory ? target.abs : path.dirname(target.abs), { recursive: true });
	if (!directory) await fs.writeFile(target.abs, "", { flag: "wx" });
	return { path: target.rel };
}

/** Renames or moves a file or folder inside the project. Refuses to replace an existing entry. */
export async function renameEntry(folder: string, from: unknown, to: unknown, hiddenFile?: string): Promise<{ path: string }> {
	const source = changeablePath(folder, from, hiddenFile);
	const target = changeablePath(folder, to, hiddenFile);
	if (!(await exists(source.abs))) throw new HttpError(404, `${source.rel} was not found.`);
	if (source.rel === target.rel) return { path: target.rel };
	// The checked path takes an existing entry's real name, so keep the name as typed (a case-only rename).
	const destination = path.join(path.dirname(target.abs), path.basename(target.rel));
	const caseOnly = samePath(source.abs, target.abs);
	if (!caseOnly && await exists(target.abs)) throw new HttpError(409, `${target.rel} already exists.`);
	if (!caseOnly && inside(source.abs, target.abs)) throw new HttpError(400, "A folder cannot be moved into itself.");
	await fs.mkdir(path.dirname(destination), { recursive: true });
	await fs.rename(source.abs, destination);
	return { path: target.rel };
}

/** Deletes a file, or a folder with everything in it. */
export async function deleteEntry(folder: string, value: unknown, hiddenFile?: string): Promise<void> {
	const target = changeablePath(folder, value, hiddenFile);
	if (!(await exists(target.abs))) throw new HttpError(404, `${target.rel} was not found.`);
	await fs.rm(target.abs, { recursive: true });
}

const contentTypes: Record<string, string> = {
	".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8",
	".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon",
	".woff2": "font/woff2", ".map": "application/json; charset=utf-8",
};

function inside(root: string, target: string): boolean {
	const relative = path.relative(root, target);
	return relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
}

export async function serveStatic(response: ServerResponse, pathname: string, webDir?: string): Promise<void> {
	const missing = () => {
		response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
		response.end("Not found.");
	};
	if (!webDir) return missing();
	const root = path.resolve(webDir);
	const relative = pathname.replace(/\\/g, "/").replace(/^\/+/, "");
	let target = path.resolve(root, relative);
	if (!inside(root, target) || relative.split("/").includes("..")) return missing();
	try {
		let stat;
		try { stat = await fs.stat(target); }
		catch (error) { if (!isMissing(error)) throw error; }
		if ((!stat || !stat.isFile()) && path.extname(target) === "") {
			target = path.join(root, "index.html");
		} else if (!stat?.isFile()) return missing();
		const [realRoot, realTarget] = await Promise.all([fs.realpath(root), fs.realpath(target)]);
		if (!inside(realRoot, realTarget)) return missing();
		const bytes = await fs.readFile(realTarget);
		response.writeHead(200, { "content-type": contentTypes[path.extname(target).toLowerCase()] ?? "application/octet-stream" });
		response.end(bytes);
	} catch (error) {
		if (isMissing(error)) return missing();
		throw error;
	}
}
