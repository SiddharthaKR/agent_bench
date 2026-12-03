import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { loadMcpLibrary, type McpLibraryServer } from "../../../src/config.ts";
import type { McpServer } from "../../../src/mcp.ts";

export const DEFAULT_ROSS_SKILLS = [
	"vivado-rtl-lint",
	"vivado-simulate-rtl",
	"vivado-timing-methodology-checks",
	"vivado-ip-configurator",
	"hls-optimize",
	"hls-run-flow",
] as const;

export const DEFAULT_ROSS_VIVADO_TOOLS = [
	"vivado_execute",
	"vivado_status",
	"vivado_log_messages",
] as const;

export interface RossConfigSection {
	skillsDir?: string;
	skills?: string[];
	tools?: string[];
}

export interface RossSkill {
	name: string;
	dir: string;
}

export interface RossSetup {
	mcp: McpServer[];
	skills: RossSkill[];
}

async function readLocalRossSection(filePath: string): Promise<RossConfigSection | undefined> {
	try {
		const parsed = JSON.parse(await readFile(filePath, "utf8")) as { ross?: unknown };
		if (parsed.ross === undefined) return undefined;
		if (!parsed.ross || typeof parsed.ross !== "object" || Array.isArray(parsed.ross)) {
			throw new Error('config.local.json "ross" section must be an object.');
		}
		return parsed.ross as RossConfigSection;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		if (error instanceof SyntaxError) throw new Error(`config.local.json could not be read: ${error.message}`);
		throw error;
	}
}

function toMcpServer(entry: McpLibraryServer, tools?: string[]): McpServer {
	return {
		name: entry.name,
		command: entry.command ?? "",
		args: entry.args ?? [],
		...(entry.url ? { url: entry.url } : {}),
		...(entry.env && Object.keys(entry.env).length > 0 ? { env: entry.env } : {}),
		...(entry.envKeys?.length ? { envKeys: entry.envKeys } : {}),
		...(tools ? { tools } : {}),
		enabled: true,
	};
}

/** Load and validate the shared AMD Ross MCP servers and guide folders from config.local.json. */
export async function loadRossSetup(configLocalPath: string | undefined, root: string): Promise<RossSetup> {
	const resolvedLocalPath = configLocalPath ?? path.join(root, "config.local.json");
	const problems: string[] = [];

	const library = await loadMcpLibrary(root, resolvedLocalPath);
	const vivadoEntry = library.find((entry) => entry.name === "ross_vivado");
	const docsEntry = library.find((entry) => entry.name === "ross_docs");
	if (!vivadoEntry) problems.push("ross_vivado not in the MCP library");
	else if (vivadoEntry.enabled === false) problems.push("ross_vivado is disabled in the MCP library");
	if (!docsEntry) problems.push("ross_docs not in the MCP library");
	else if (docsEntry.enabled === false) problems.push("ross_docs is disabled in the MCP library");

	const ross = await readLocalRossSection(resolvedLocalPath);

	let vivadoTools: string[] = [...DEFAULT_ROSS_VIVADO_TOOLS];
	if (ross?.tools !== undefined) {
		if (!Array.isArray(ross.tools) || !ross.tools.every((t) => typeof t === "string" && t.trim().length > 0)) {
			problems.push("ross.tools must be an array of non-empty strings");
		} else {
			vivadoTools = [...ross.tools];
		}
	}

	let skillNames: string[] | undefined = [...DEFAULT_ROSS_SKILLS];
	if (ross?.skills !== undefined) {
		if (!Array.isArray(ross.skills) || !ross.skills.every((s) => typeof s === "string" && s.trim().length > 0)) {
			problems.push("ross.skills must be an array of non-empty skill names");
			skillNames = undefined;
		} else {
			skillNames = [...ross.skills];
		}
	}

	const rawSkillsDir = typeof ross?.skillsDir === "string" ? ross.skillsDir.trim() : "";
	const skills: RossSkill[] = [];
	if (!rawSkillsDir) {
		problems.push("ross.skillsDir not configured");
	} else {
		const skillsDir = path.resolve(root, rawSkillsDir);
		const dirOk = await stat(skillsDir).then((info) => info.isDirectory(), () => false);
		if (!dirOk) {
			problems.push(`ross.skillsDir does not exist: ${skillsDir}`);
		} else if (skillNames) {
			for (const name of skillNames) {
				if (name.includes("/") || name.includes("\\") || name === "." || name === "..") {
					problems.push(`invalid Ross skill name ${name}`);
					continue;
				}
				const dir = path.join(skillsDir, name);
				const skillFile = path.join(dir, "SKILL.md");
				const fileOk = await stat(skillFile).then((info) => info.isFile(), () => false);
				if (!fileOk) problems.push(`skill ${name} has no SKILL.md in ${dir}`);
				else skills.push({ name, dir });
			}
		}
	}

	if (problems.length > 0) {
		throw new Error(`AMD Ross setup is incomplete: ${problems.join("; ")}.`);
	}

	return {
		mcp: [toMcpServer(vivadoEntry!, vivadoTools), toMcpServer(docsEntry!)],
		skills,
	};
}
