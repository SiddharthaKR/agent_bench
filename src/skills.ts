import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { ToolSpec } from "./types.ts";

export interface Skill {
	name: string;
	description: string;
	always: boolean;
	text: string;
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

export function validateSkillNames(skills: Skill[], names: string[], agent: string): void {
	for (const name of names) {
		if (!skills.some((skill) => skill.name === name)) throw new Error(`Unknown skill "${name}" for agent "${agent}".`);
	}
}

export function skillTool(skills: Skill[]): ToolSpec {
	return {
		name: "use_skill",
		summary: "Read an engineering skill.",
		args: [{ name: "name", type: "string", required: true, help: "skill name" }],
		async run(args) {
			const skill = skills.find((candidate) => candidate.name === args.name);
			return skill ? { ok: true, text: skill.text } : { ok: false, text: `Unknown skill. Available skills: ${skills.map((s) => s.name).join(", ")}.` };
		},
	};
}
