import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { resolveInWorkspace } from "./tools/paths.ts";

const execFileAsync = promisify(execFile);

export const GIT_TIMEOUT_MS = 30_000;
const MAX_BUFFER = 16 * 1024 * 1024;
const MAX_UNTRACKED_DIFF_BYTES = 2 * 1024 * 1024;

export type ChangeKind = "M" | "A" | "D" | "?";

export interface ChangedFile {
	path: string;
	kind: ChangeKind;
}

export interface ChangedFileStat extends ChangedFile {
	added: number;
	removed: number;
}

const BRANCH_RE = /^agent\/[a-z0-9._/-]+$/;

/** Checks that a branch name is a safe agent/<slug> ref. */
export function validateBranchName(name: string): boolean {
	if (!name || name.startsWith("-")) return false;
	if (!BRANCH_RE.test(name)) return false;
	if (name.includes("..") || name.includes("//") || name.endsWith("/") || name.endsWith(".lock")) return false;
	return true;
}

async function runGit(folder: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
	try {
		const { stdout, stderr } = await execFileAsync("git", args, {
			cwd: folder,
			timeout: GIT_TIMEOUT_MS,
			maxBuffer: MAX_BUFFER,
			encoding: "utf8",
			windowsHide: true,
			env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
		});
		return { stdout, stderr };
	} catch (error) {
		const err = error as NodeJS.ErrnoException & { killed?: boolean; signal?: string; stderr?: string };
		if (err.code === "ENOENT") {
			// Distinguish missing git binary vs missing cwd folder.
			const folderOk = await stat(folder).then((s) => s.isDirectory(), () => false);
			if (!folderOk) throw new Error(`Folder does not exist: ${folder}`);
			throw new Error("git is not installed or not on PATH.");
		}
		if (err.killed || err.signal === "SIGTERM") {
			throw new Error(`git command timed out after ${GIT_TIMEOUT_MS / 1000} s.`);
		}
		const msg = (err.stderr || err.message || "").trim();
		if (/not a git repository/i.test(msg)) {
			throw new Error("Folder is not a git repository.");
		}
		throw new Error(msg || "git command failed.");
	}
}

async function hasHead(folder: string): Promise<boolean> {
	try {
		await runGit(folder, ["rev-parse", "--verify", "HEAD"]);
		return true;
	} catch {
		return false;
	}
}

/** Returns true when folder is inside a git working tree. */
export async function isRepo(folder: string): Promise<boolean> {
	const exists = await stat(folder).then((s) => s.isDirectory(), () => false);
	if (!exists) return false;
	try {
		const { stdout } = await runGit(folder, ["rev-parse", "--is-inside-work-tree"]);
		return stdout.trim() === "true";
	} catch {
		return false;
	}
}

/** Returns the current branch name, or throws if not a git repo. */
export async function currentBranch(folder: string): Promise<string> {
	try {
		const { stdout } = await runGit(folder, ["rev-parse", "--abbrev-ref", "HEAD"]);
		const branch = stdout.trim();
		if (branch && branch !== "HEAD") return branch;
	} catch (error) {
		const msg = error instanceof Error ? error.message : String(error);
		if (/not a git repository/i.test(msg) || /git is not installed/i.test(msg) || /Folder does not exist/i.test(msg)) {
			throw error;
		}
	}
	const { stdout } = await runGit(folder, ["symbolic-ref", "--short", "HEAD"]);
	return stdout.trim();
}

function mapStatusKind(x: string, y: string): ChangeKind {
	if (x === "?" && y === "?") return "?";
	if (x === "D" || y === "D") return "D";
	if (x === "A") return "A";
	return "M";
}

/** Lists changed and untracked files using git status --porcelain. */
export async function changedFiles(folder: string): Promise<ChangedFile[]> {
	// The project may be a subfolder of a bigger repo (a Vivado project inside a monorepo): list only its
	// changes, with paths relative to it, because porcelain paths are always relative to the repo root.
	const { stdout } = await runGit(folder, ["status", "--porcelain=v1", "-z", "-uall", "--", "."]);
	if (!stdout) return [];
	const prefix = (await runGit(folder, ["rev-parse", "--show-prefix"])).stdout.trim().replace(/\\/g, "/");
	const parts = stdout.split("\0");
	const out: ChangedFile[] = [];
	for (let i = 0; i < parts.length; i++) {
		const entry = parts[i];
		if (!entry || entry.length < 4) continue;
		const x = entry[0]!;
		const y = entry[1]!;
		const repoRel = entry.slice(3).replace(/\\/g, "/");
		if (x === "R" || x === "C") i++; // Skip original path for rename/copy.
		if (!repoRel.startsWith(prefix)) continue;
		out.push({ path: repoRel.slice(prefix.length), kind: mapStatusKind(x, y) });
	}
	return out;
}

async function countUntrackedLines(folder: string, relPath: string): Promise<number> {
	const resolved = resolveInWorkspace(folder, relPath);
	if (!resolved.ok) return 0;
	try {
		const info = await stat(resolved.abs);
		if (!info.isFile() || info.size > MAX_UNTRACKED_DIFF_BYTES) return 0;
		const buf = await readFile(resolved.abs);
		if (buf.includes(0)) return 0;
		const text = buf.toString("utf8").replace(/\r\n/g, "\n");
		if (!text) return 0;
		const lines = text.split("\n");
		if (lines.at(-1) === "") lines.pop();
		return lines.length;
	} catch {
		return 0;
	}
}

/** Lists changed files with added/removed line counts against HEAD. */
export async function changedFilesWithStats(folder: string): Promise<ChangedFileStat[]> {
	const files = await changedFiles(folder);
	if (files.length === 0) return [];
	const headExists = await hasHead(folder);
	const numstatArgs = headExists ? ["diff", "--numstat", "--relative", "HEAD"] : ["diff", "--numstat", "--relative", "--cached"];
	const stats = new Map<string, { added: number; removed: number }>();
	try {
		const { stdout } = await runGit(folder, numstatArgs);
		for (const line of stdout.split(/\r?\n/)) {
			if (!line.trim()) continue;
			const [addStr, delStr, ...rest] = line.split("\t");
			const filePath = rest.join("\t").replace(/\\/g, "/");
			if (!filePath) continue;
			const added = addStr === "-" ? 0 : Number(addStr) || 0;
			const removed = delStr === "-" ? 0 : Number(delStr) || 0;
			stats.set(filePath, { added, removed });
		}
	} catch {
		// Fall back to zero counts if numstat fails.
	}
	const out: ChangedFileStat[] = [];
	for (const file of files) {
		if (file.kind === "?") {
			const added = await countUntrackedLines(folder, file.path);
			out.push({ ...file, added, removed: 0 });
		} else {
			const statEntry = stats.get(file.path) ?? { added: 0, removed: 0 };
			out.push({ ...file, ...statEntry });
		}
	}
	return out;
}

/** Returns unified diff against HEAD for a path, or an all-new diff for untracked files. */
export async function fileDiff(folder: string, relPath: string): Promise<string> {
	const resolved = resolveInWorkspace(folder, relPath);
	if (!resolved.ok) throw new Error(resolved.text);
	const cleanRel = resolved.rel.replace(/\\/g, "/");
	const { stdout: untrackedOut } = await runGit(folder, ["ls-files", "--others", "--exclude-standard", "--", cleanRel]);
	if (untrackedOut.trim()) {
		const info = await stat(resolved.abs).catch(() => null);
		if (!info?.isFile()) throw new Error(`File not found: ${cleanRel}`);
		if (info.size > MAX_UNTRACKED_DIFF_BYTES) {
			return `--- /dev/null\n+++ b/${cleanRel}\n@@ -0,0 +1 @@\n+(file over 2 MB)\n`;
		}
		const buf = await readFile(resolved.abs);
		if (buf.includes(0)) {
			return `Binary file ${cleanRel} added\n`;
		}
		const text = buf.toString("utf8").replace(/\r\n/g, "\n");
		const lines = text.split("\n");
		if (lines.at(-1) === "") lines.pop();
		if (lines.length === 0) {
			return `--- /dev/null\n+++ b/${cleanRel}\n`;
		}
		return [
			`--- /dev/null`,
			`+++ b/${cleanRel}`,
			`@@ -0,0 +1,${lines.length} @@`,
			...lines.map((l) => `+${l}`),
		].join("\n") + "\n";
	}
	const headExists = await hasHead(folder);
	const diffArgs = headExists
		? ["diff", "HEAD", "--", cleanRel]
		: ["diff", "--cached", "--", cleanRel];
	const { stdout } = await runGit(folder, diffArgs);
	return stdout;
}

/** Creates and switches to a new branch matching agent/<slug>. */
export async function createBranch(folder: string, name: string): Promise<void> {
	if (!validateBranchName(name)) {
		throw new Error(`Invalid branch name "${name}". Must match agent/<slug> with [a-z0-9._/-].`);
	}
	await runGit(folder, ["checkout", "-b", name]);
}

/** Stages all changes and commits them with the given message. */
export async function commitAll(folder: string, message: string): Promise<void> {
	await runGit(folder, ["add", "-A", "--", "."]);
	await runGit(folder, ["commit", "-m", message]);
}

/** Creates a new git worktree at dir on a new branch matching agent/<slug>. */
export async function addWorktree(folder: string, branch: string, dir: string): Promise<void> {
	if (!validateBranchName(branch)) {
		throw new Error(`Invalid branch name "${branch}". Must match agent/<slug> with [a-z0-9._/-].`);
	}
	await runGit(folder, ["worktree", "add", "-b", branch, path.resolve(dir)]);
}

/** Removes a git worktree at dir and prunes stale worktree entries. */
export async function removeWorktree(folder: string, dir: string): Promise<void> {
	await runGit(folder, ["worktree", "remove", "--force", path.resolve(dir)]);
	await runGit(folder, ["worktree", "prune"]);
}
