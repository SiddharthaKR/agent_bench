/**
 * Settings: config.json is shared and committed; config.local.json (optional,
 * not committed) holds what differs on one machine, such as model ids or the
 * full path of the simulator. Local values win.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { McpServer } from "./mcp.ts";
import type { ServerConfig } from "./model.ts";
import type { CommandConfig } from "./types.ts";
import type { QualityCommands } from "./shared/api.ts";

export type McpEnvStore = Record<string, Record<string, Record<string, string>>>;

export interface Config {
	/** Named profiles supply model limits and request settings. */
	servers: Record<string, ServerConfig>;
	commands: CommandConfig & QualityCommands;
	mcpEnv?: McpEnvStore;
}

async function readLocalConfig(filePath: string): Promise<Partial<Config>> {
	try {
		return JSON.parse(await readFile(filePath, "utf8")) as Partial<Config>;
	} catch (error) {
		// A missing file is normal. A file that is there but broken should not be ignored silently.
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`config.local.json could not be read: ${(error as Error).message}`);
		return {};
	}
}

export async function loadConfig(root: string, configLocal?: string): Promise<Config> {
	const shared = JSON.parse(await readFile(path.join(root, "config.json"), "utf8")) as Config;
	const local = await readLocalConfig(configLocal ?? path.join(root, "config.local.json"));
	const servers: Record<string, ServerConfig> = { ...shared.servers };
	for (const [id, server] of Object.entries(local.servers ?? {})) servers[id] = { ...servers[id], ...server };
	return { servers, commands: { ...shared.commands, ...local.commands }, ...(local.mcpEnv ? { mcpEnv: local.mcpEnv } : {}) };
}

export async function readAgentMcpEnv(configLocalPath: string, agentId: string): Promise<Record<string, Record<string, string>>> {
	const local = await readLocalConfig(configLocalPath);
	return local.mcpEnv?.[agentId] ?? {};
}

export async function saveMcpEnv(configLocalPath: string, agentId: string, serverName: string, env: Record<string, string>): Promise<void> {
	const local = await readLocalConfig(configLocalPath);
	const mcpEnv: McpEnvStore = { ...(local.mcpEnv ?? {}) };
	const agentEnv: Record<string, Record<string, string>> = { ...(mcpEnv[agentId] ?? {}) };
	if (Object.keys(env).length === 0) delete agentEnv[serverName];
	else agentEnv[serverName] = env;
	if (Object.keys(agentEnv).length === 0) delete mcpEnv[agentId];
	else mcpEnv[agentId] = agentEnv;
	const updated: Partial<Config> = { ...local };
	if (Object.keys(mcpEnv).length === 0) delete updated.mcpEnv;
	else updated.mcpEnv = mcpEnv;
	await mkdir(path.dirname(configLocalPath), { recursive: true });
	await writeFile(configLocalPath, JSON.stringify(updated, null, "\t") + "\n", "utf8");
}

export async function resolveMcpServersEnv(
	servers: readonly McpServer[],
	agentId: string,
	configLocalPath?: string,
): Promise<McpServer[]> {
	if (!configLocalPath) return [...servers];
	const agentEnv = await readAgentMcpEnv(configLocalPath, agentId);
	return servers.map((server) => {
		const localEnv = agentEnv[server.name];
		if (!localEnv) return server;
		return { ...server, env: { ...server.env, ...localEnv } };
	});
}
