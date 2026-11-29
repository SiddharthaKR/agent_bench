import { execFile } from "node:child_process";
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const SKILL_NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_BODY_CHARS = 50_000;
const MAX_SUPPORT_BYTES = 2 * 1024 * 1024;
const GIT_TIMEOUT_MS = 60_000;

export interface SupportingFile {
	relPath: string;
	content: Buffer;
}

export interface SkillCandidate {
	name: string;
	suggestedName: string;
	nameValid: boolean;
	description: string;
	body: string;
	bodyChars: number;
	extraHeaders: Record<string, string>;
	source: string;
	supportingFiles: SupportingFile[];
	supportingBytes: number;
	hasConflict: boolean;
	error?: string;
}

export interface SkillImportSelection {
	candidate: SkillCandidate;
	name: string;
	conflict?: "replace" | "rename";
}

export function isValidSkillName(name: string): boolean {
	return SKILL_NAME_RE.test(name);
}

export function cleanSkillName(raw: string): string {
	const cleaned = raw
		.toLowerCase()
		.replace(/[^a-z0-9-]+/g, "-")
		.replace(/-+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 64)
		.replace(/-+$/, "");
	return cleaned || "skill";
}

export function parseSkillFrontMatter(raw: string): { fields: Record<string, string>; body: string } {
	const normalized = raw.replace(/\r\n/g, "\n");
	const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(normalized);
	if (!match) throw new Error("SKILL.md is missing YAML front matter.");
	const fields: Record<string, string> = {};
	const lines = match[1]!.split("\n");
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i]!;
		if (!line.trim() || line.trim().startsWith("#")) continue;
		const field = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
		if (!field) continue;
		let value = field[2]!.trim();
		// YAML block scalars (description: > or |, with -/+ variants) continue on the indented lines below;
		// this app's header keeps one line per field, so they are joined with spaces.
		if (/^[>|][+-]?$/.test(value)) {
			const parts: string[] = [];
			while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]!) || !lines[i + 1]!.trim())) parts.push(lines[++i]!.trim());
			value = parts.filter(Boolean).join(" ");
		}
		fields[field[1]!] = value.replace(/^(["'])(.*)\1$/, "$2");
	}
	return { fields, body: normalized.slice(match[0].length).trim() };
}

function assertInside(baseDir: string, targetPath: string): void {
	const rel = path.relative(path.resolve(baseDir), path.resolve(targetPath));
	if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
		throw new Error(`Path "${targetPath}" escapes the target folder.`);
	}
}

async function collectSupportingFiles(skillDir: string): Promise<{ files: SupportingFile[]; totalBytes: number; error?: string }> {
	const files: SupportingFile[] = [];
	let totalBytes = 0;
	let error: string | undefined;

	async function walk(current: string): Promise<void> {
		const entries = await readdir(current, { withFileTypes: true });
		for (const entry of entries) {
			if (entry.name === ".git") continue;
			const full = path.join(current, entry.name);
			const info = await lstat(full);
			if (info.isSymbolicLink()) {
				error = `Symbolic link "${entry.name}" is not allowed.`;
				return;
			}
			if (info.isDirectory()) {
				await walk(full);
				if (error) return;
			} else if (info.isFile()) {
				const rel = path.relative(skillDir, full).replace(/\\/g, "/");
				if (rel === "SKILL.md") continue;
				totalBytes += info.size;
				if (totalBytes > MAX_SUPPORT_BYTES) {
					error = `Supporting files exceed the 2 MB limit (${totalBytes} bytes).`;
					return;
				}
				assertInside(skillDir, full);
				files.push({ relPath: rel, content: await readFile(full) });
			}
		}
	}

	await walk(skillDir);
	return { files, totalBytes, error };
}

async function existingSkillNames(agentDir: string): Promise<Set<string>> {
	const dir = path.join(agentDir, "skills");
	const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
	const names = new Set<string>();
	for (const entry of entries) {
		if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
		names.add(entry.name.slice(0, -3));
		try {
			const { fields } = parseSkillFrontMatter(await readFile(path.join(dir, entry.name), "utf8"));
			if (fields.name) names.add(fields.name);
		} catch { /* Ignore invalid existing files when checking names. */ }
	}
	return names;
}

async function buildCandidate(skillFile: string, sourceLabel: string, existing: Set<string>): Promise<SkillCandidate> {
	const raw = await readFile(skillFile, "utf8");
	const { fields, body } = parseSkillFrontMatter(raw);
	const rawName = fields.name ?? path.basename(path.dirname(skillFile));
	const nameValid = isValidSkillName(rawName);
	const suggestedName = nameValid ? rawName : cleanSkillName(rawName);
	const description = fields.description || `Imported skill ${suggestedName}`;
	const extraHeaders: Record<string, string> = {};
	for (const [key, value] of Object.entries(fields)) {
		if (key !== "name" && key !== "description" && key !== "always" && value) extraHeaders[key] = value;
	}
	const skillDir = path.dirname(skillFile);
	const support = await collectSupportingFiles(skillDir);
	let error = support.error;
	if (!error && body.length > MAX_BODY_CHARS) {
		error = `Skill body exceeds ${MAX_BODY_CHARS} characters (${body.length}).`;
	}
	return {
		name: rawName,
		suggestedName,
		nameValid,
		description,
		body,
		bodyChars: body.length,
		extraHeaders,
		source: sourceLabel,
		supportingFiles: support.files,
		supportingBytes: support.totalBytes,
		hasConflict: existing.has(suggestedName),
		...(error ? { error } : {}),
	};
}

async function findSkillFiles(rootDir: string): Promise<string[]> {
	const found: string[] = [];
	async function walk(dir: string): Promise<void> {
		const entries = await readdir(dir, { withFileTypes: true });
		for (const entry of entries) {
			if (entry.name === ".git") continue;
			const full = path.join(dir, entry.name);
			const info = await lstat(full);
			if (info.isSymbolicLink()) continue;
			if (info.isDirectory()) await walk(full);
			else if (info.isFile() && entry.name === "SKILL.md") found.push(full);
		}
	}
	await walk(rootDir);
	return found.sort();
}

export async function discoverSkillsFromPath(sourcePath: string, agentDir: string, sourceLabel?: string): Promise<SkillCandidate[]> {
	const resolved = path.resolve(sourcePath);
	const info = await lstat(resolved);
	if (info.isSymbolicLink()) throw new Error("Symbolic links are not allowed as skill sources.");
	const existing = await existingSkillNames(agentDir);
	if (info.isFile()) {
		if (path.basename(resolved) !== "SKILL.md") throw new Error("Expected a SKILL.md file or a folder.");
		return [await buildCandidate(resolved, sourceLabel ?? resolved, existing)];
	}
	if (!info.isDirectory()) throw new Error("Source path must be a SKILL.md file or a folder.");
	const files = await findSkillFiles(resolved);
	if (!files.length) throw new Error("No SKILL.md files found in that folder.");
	const candidates: SkillCandidate[] = [];
	for (const file of files) {
		const rel = path.relative(resolved, file).replace(/\\/g, "/");
		const label = sourceLabel ? `${sourceLabel} (${rel})` : file;
		candidates.push(await buildCandidate(file, label, existing));
	}
	return candidates;
}

export async function discoverSkillsFromGit(
	url: string,
	agentDir: string,
	options: { timeoutMs?: number; allowLocalForTest?: boolean; gitCommand?: string } = {},
): Promise<{ candidates: SkillCandidate[] }> {
	const trimmed = url.trim();
	if (!options.allowLocalForTest && !trimmed.startsWith("https://")) {
		throw new Error("Only https:// git URLs are allowed.");
	}
	const tempDir = await mkdtemp(path.join(os.tmpdir(), "agentbench-skill-git-"));
	const git = options.gitCommand ?? "git";
	try {
		await new Promise<void>((resolve, reject) => {
			execFile(
				git,
				// "--" keeps the URL from ever being read as a git option.
				["clone", "--depth", "1", "--", trimmed, tempDir],
				// A private repository must fail at once, not wait for a password prompt nobody can see.
				{ timeout: options.timeoutMs ?? GIT_TIMEOUT_MS, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" } },
				(error, _stdout, stderr) => {
					if (!error) return resolve();
					const err = error as NodeJS.ErrnoException;
					if (err.code === "ENOENT") return reject(new Error("git is not installed or not on PATH."));
					reject(new Error(`git clone failed: ${(stderr || err.message).trim()}`));
				},
			);
		});
		const candidates = await discoverSkillsFromPath(tempDir, agentDir, trimmed);
		return { candidates };
	} finally {
		await rm(tempDir, { recursive: true, force: true });
	}
}

export function formatSkillMarkdown(candidate: SkillCandidate, name: string): string {
	const extra = Object.entries(candidate.extraHeaders).map(([k, v]) => `${k}: ${v}`);
	extra.push(`source: ${candidate.source}`);
	const comment = `<!-- imported: ${extra.join(", ")} -->`;
	const supportNote = candidate.supportingFiles.length
		? `\n\nSupporting files are in skills/${name}/: ${candidate.supportingFiles.map((f) => f.relPath).join(", ")}.`
		: "";
	const body = `${comment}\n\n${candidate.body}${supportNote}`.trim();
	return `---\nname: ${name}\ndescription: ${candidate.description}\nalways: false\n---\n\n${body}\n`;
}

export async function importSkills(agentDir: string, selections: SkillImportSelection[]): Promise<{ imported: string[] }> {
	const skillsDir = path.join(agentDir, "skills");
	await mkdir(skillsDir, { recursive: true });
	const existing = await existingSkillNames(agentDir);
	const imported: string[] = [];

	for (const { candidate, name, conflict } of selections) {
		if (!isValidSkillName(name)) {
			throw new Error(`Invalid skill name "${name}". Use 1 to 64 lowercase letters, digits, or dashes.`);
		}
		if (candidate.error) throw new Error(candidate.error);
		if (candidate.body.length > MAX_BODY_CHARS) {
			throw new Error(`Skill "${name}" exceeds ${MAX_BODY_CHARS} characters.`);
		}
		if (candidate.supportingBytes > MAX_SUPPORT_BYTES) {
			throw new Error(`Supporting files for "${name}" exceed 2 MB.`);
		}
		if (existing.has(name) && conflict !== "replace") {
			throw new Error(`Skill "${name}" is already in use.`);
		}
		const targetFile = path.join(skillsDir, `${name}.md`);
		assertInside(skillsDir, targetFile);
		if (candidate.supportingFiles.length) {
			const supportDir = path.join(skillsDir, name);
			assertInside(skillsDir, supportDir);
			await rm(supportDir, { recursive: true, force: true });
			for (const file of candidate.supportingFiles) {
				const dest = path.join(supportDir, file.relPath);
				assertInside(supportDir, dest);
				await mkdir(path.dirname(dest), { recursive: true });
				await writeFile(dest, file.content);
			}
		}
		await writeFile(targetFile, formatSkillMarkdown(candidate, name), "utf8");
		existing.add(name);
		imported.push(name);
	}
	return { imported };
}
