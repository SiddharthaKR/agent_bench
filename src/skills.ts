import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { isValidSkillName, parseSkillFrontMatter } from "./skill-import.ts";
import type { ToolSpec } from "./types.ts";

export interface Skill {
	name: string;
	description: string;
	always: boolean;
	text: string;
	global?: true;
}

export async function loadSkills(agentDir: string, enabled?: string[], onSkip?: (note: string) => void): Promise<Skill[]> {
	const dir = path.join(agentDir, "skills");
	let names: string[];
	try { names = (await readdir(dir, { withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => entry.name); } catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	}
	const skills: Skill[] = [];
	for (const file of names.sort()) {
		if (!file.endsWith(".md")) continue;
		const raw = (await readFile(path.join(dir, file), "utf8")).replace(/\r\n/g, "\n");
		const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(raw);
		if (!match) {
			onSkip?.(`Skipped skill "${file}": missing front matter.`);
			continue;
		}
		const fields: Record<string, string> = {};
		let skipReason = "";
		for (const line of match[1]!.split("\n")) {
			const field = /^(name|description|always):\s*(.+)$/.exec(line);
			if (!field) { skipReason = `unsupported header line "${line.trim()}"`; break; }
			if (Object.hasOwn(fields, field[1]!)) { skipReason = `duplicate "${field[1]}" header`; break; }
			fields[field[1]!] = field[2]!.trim().replace(/^(["'])(.*)\1$/, "$2");
		}
		const { name, description, always } = fields;
		if (skipReason) {
			onSkip?.(`Skipped skill "${file}": ${skipReason}.`);
			continue;
		}
		if (!name || !description || !["true", "false"].includes(always ?? "")) {
			onSkip?.(`Skipped skill "${file}": missing or invalid name, description, or always field.`);
			continue;
		}
		if (enabled && !enabled.includes(name)) continue;
		skills.push({ name, description, always: always === "true", text: raw.slice(match[0].length).trim() });
	}
	return skills;
}

export function globalSkillDirsForAgents(agentsDirs: readonly string[]): string[] {
	const home = homedir();
	return [...new Set([
		...agentsDirs
			.map((dir) => path.resolve(dir))
			.filter((dir) => path.basename(dir) === "agents")
			.map((dir) => path.join(path.dirname(dir), "skills")),
		path.join(home, ".agents", "skills"),
		path.join(home, ".codex", "skills"),
	])];
}

async function loadGlobalSkill(root: string, file: string): Promise<Skill | undefined> {
	try {
		const info = await lstat(file);
		if (!info.isFile() || info.size > 256 * 1024) return;
		const resolved = await realpath(file);
		const relative = path.relative(root, resolved);
		if (relative.startsWith(".." + path.sep) || relative === ".." || path.isAbsolute(relative)) return;
		const { fields, body } = parseSkillFrontMatter(await readFile(resolved, "utf8"));
		const { name, description, always } = fields;
		if (!name || !isValidSkillName(name) || !description || body.length > 50_000) return;
		if (always !== undefined && always !== "true" && always !== "false") return;
		return { name, description, always: always === "true", text: body, global: true };
	} catch {
		// A deleted, unreadable, or invalid library entry does not prevent opening an agent.
	}
}

export async function loadAgentSkillCatalog(
	agentDir: string,
	globalDirs: readonly string[] = globalSkillDirsForAgents([path.dirname(agentDir)]),
	onSkip?: (note: string) => void,
): Promise<Skill[]> {
	const skills = await loadSkills(agentDir, undefined, onSkip);
	const names = new Set(skills.map((skill) => skill.name));
	for (const dir of globalDirs) {
		const info = await lstat(dir).catch(() => undefined);
		if (!info?.isDirectory()) continue;
		const root = await realpath(dir).catch(() => undefined);
		if (!root) continue;
		const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
		for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
			if (entry.name.startsWith(".")) continue;
			const file = entry.isDirectory()
				? path.join(root, entry.name, "SKILL.md")
				: entry.isFile() && entry.name.endsWith(".md") ? path.join(root, entry.name) : undefined;
			if (!file) continue;
			const skill = await loadGlobalSkill(root, file);
			if (!skill || names.has(skill.name)) continue;
			names.add(skill.name);
			skills.push(skill);
		}
	}
	return skills;
}

export function agentSkillEnabled(skill: Skill, enabled: readonly string[] | undefined): boolean {
	return enabled?.includes(skill.name) ?? !skill.global;
}

export function validateSkillNames(skills: Skill[], names: string[], agent: string): void {
	for (const name of names) {
		if (!skills.some((skill) => skill.name === name)) throw new Error(`Unknown skill "${name}" for agent "${agent}".`);
	}
}

export function skillTool(skills: Skill[], onLoad?: (name: string) => void): ToolSpec {
	return {
		name: "use_skill",
		summary: "Read an engineering skill.",
		args: [{ name: "name", type: "string", required: true, help: "skill name" }],
		async run(args) {
			const skill = skills.find((candidate) => candidate.name === args.name);
			if (skill) onLoad?.(skill.name);
			return skill ? { ok: true, text: skill.text } : { ok: false, text: `Unknown skill. Available skills: ${skills.map((s) => s.name).join(", ")}.` };
		},
	};
}
