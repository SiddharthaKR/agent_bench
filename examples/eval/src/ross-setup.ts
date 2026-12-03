import { access, copyFile, cp, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { AgentFile } from "../../../src/agent.ts";
import { loadMcpLibrary, type McpLibraryServer } from "../../../src/config.ts";
import type { McpServer } from "../../../src/mcp.ts";
import { discoverSkillsFromPath, importSkills, isValidSkillName } from "../../../src/skill-import.ts";
import { loadSkills } from "../../../src/skills.ts";
import { ipPinsEnabled } from "../../../src/tools/ip/settings.ts";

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

/**
 * Copy an agent folder into a run-local directory and equip the copy with inline Ross MCP servers
 * and imported Ross guide skills, leaving the original agent folder untouched.
 */
export async function prepareRossAgent(sourceDir: string, targetDir: string, setup: RossSetup): Promise<void> {
	await mkdir(targetDir, { recursive: true });
	await copyFile(path.join(sourceDir, "agent.json"), path.join(targetDir, "agent.json"));
	await copyFile(path.join(sourceDir, "prompt.md"), path.join(targetDir, "prompt.md"));

	const srcSkills = path.join(sourceDir, "skills");
	const dstSkills = path.join(targetDir, "skills");
	if (await access(srcSkills).then(() => true, () => false)) {
		await cp(srcSkills, dstSkills, { recursive: true });
	} else {
		await mkdir(dstSkills, { recursive: true });
	}

	const agentFile = JSON.parse(await readFile(path.join(targetDir, "agent.json"), "utf8")) as AgentFile;
	// Preserve ipPins default when the source agent is "fpga" and target folder name is "<id>-ross".
	if (agentFile.ipPins === undefined && ipPinsEnabled(path.basename(sourceDir), undefined)) {
		agentFile.ipPins = true;
	}

	// Copy sibling subagent folders if referenced so ask_agent keeps working from the run-local agents folder.
	for (const subId of agentFile.subagents ?? []) {
		const srcSub = path.join(path.dirname(sourceDir), subId);
		const dstSub = path.join(path.dirname(targetDir), subId);
		const srcExists = await access(path.join(srcSub, "agent.json")).then(() => true, () => false);
		const dstExists = await access(dstSub).then(() => true, () => false);
		if (srcExists && !dstExists) {
			await cp(srcSub, dstSub, { recursive: true });
		}
	}

	const selections = [];
	for (const skill of setup.skills) {
		const candidates = await discoverSkillsFromPath(path.join(skill.dir, "SKILL.md"), targetDir, skill.dir);
		const candidate = candidates[0];
		if (!candidate) throw new Error(`Skill ${skill.name} could not be loaded from ${skill.dir}.`);
		if (candidate.error) throw new Error(`Skill ${skill.name} is invalid: ${candidate.error}`);
		const name = isValidSkillName(skill.name) ? skill.name : candidate.suggestedName;
		selections.push({ candidate, name, conflict: "replace" as const });
	}
	const { imported } = await importSkills(targetDir, selections);

	const inlineMcp: McpServer[] = setup.mcp.map((server) => ({
		name: server.name,
		command: server.command,
		args: server.args,
		...(server.url ? { url: server.url } : {}),
		...(server.env && Object.keys(server.env).length > 0 ? { env: server.env } : {}),
		...(server.tools ? { tools: [...server.tools] } : {}),
		enabled: true,
	}));
	const rossNames = new Set(inlineMcp.map((entry) => entry.name));
	const existingMcp = (agentFile.mcp ?? []).filter((entry) => {
		const name = "use" in entry ? entry.use : entry.name;
		return !rossNames.has(name);
	});
	agentFile.mcp = [...existingMcp, ...inlineMcp];

	const baseSkills = Array.isArray(agentFile.skills)
		? agentFile.skills
		: (await loadSkills(targetDir)).map((skill) => skill.name);
	agentFile.skills = [...new Set([...baseSkills, ...imported])];

	await writeFile(path.join(targetDir, "agent.json"), JSON.stringify(agentFile, null, "\t") + "\n");
}
