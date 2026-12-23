/**
 * Settings: config.json is shared and committed; config.local.json (optional,
 * not committed) holds what differs on one machine, such as model ids or the
 * full path of the simulator. Local values win.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";
import path from "node:path";
import { knowledgeDir } from "./knowledge/library.ts";
import type { EmbedSetup } from "./knowledge/embeddings.ts";
import { isHttpMcpUrl, type McpServer } from "./mcp.ts";
import type { McpLibraryInfo } from "./shared/agents.ts";
import type { ServerConfig } from "./model.ts";
import type { CommandConfig } from "./types.ts";
import type { QualityCommands } from "./shared/api.ts";
import { normalizeRedactionConfig, type CloudConfig, type CloudSettings, type RedactionConfig } from "./shared/cloud.ts";

export type McpEnvStore = Record<string, Record<string, Record<string, string>>>;

export interface SearxngConfig {
	enabled: boolean;
	url?: string;
}

export interface WebFetchConfig {
	enabled: boolean;
	maxChars?: number;
	allowLocal?: boolean;
	/** http(s) proxy for web_fetch only; used ahead of HTTPS_PROXY / HTTP_PROXY. */
	proxy?: string;
}

export interface KnowledgeSourceConfig {
	name: string;
	enabled: boolean;
	kind: "search";
	url: string;
	method?: "POST" | "GET";
	headers?: Record<string, string>;
	queryField?: string;
	topKField?: string;
	resultsPath?: string;
	textField?: string;
	sourceField?: string;
	answerPath?: string;
}

export interface LearnHarnessConfig {
	enabled: boolean;
	url?: string;
	headers?: Record<string, string>;
}

export interface ConnectorsConfig {
	searxng?: SearxngConfig;
	webFetch?: WebFetchConfig;
	knowledge?: KnowledgeSourceConfig[];
	learnHarness?: LearnHarnessConfig;
	/**
	 * The knowledge library. config.local.json saves only `embed: { server, model }` (the embedding model, optional);
	 * loading adds the folder and the chosen server's address, so search can embed questions.
	 */
	library?: { dir?: string; embed?: { server: string; model: string } | EmbedSetup };
}

export interface McpLibraryServer {
	name: string;
	command: string;
	args?: string[];
	url?: string;
	env?: Record<string, string>;
	envKeys?: string[];
	enabled?: boolean;
}

export type AgentMcpEntry =
	| McpServer
	| { use: string; enabled: boolean; tools?: string[] };

export interface HostConfig {
	ssh?: string;
	role?: string;
	allow?: string[];
}

export interface Config {
	vivado?: { root?: string };
	gtkwave?: string;
	wireshark?: string;
	/** Named profiles supply model limits and request settings. */
	servers: Record<string, ServerConfig>;
	/** Optional server id used for AI workflow drafts. */
	draftServer?: string;
	commands: CommandConfig & QualityCommands;
	hosts?: Record<string, HostConfig>;
	mcpEnv?: McpEnvStore;
	mcpServers?: McpLibraryServer[];
	connectors?: ConnectorsConfig;
	cloud?: CloudConfig;
}

function mergeKnowledgeSources(
	shared: readonly KnowledgeSourceConfig[] = [],
	local: readonly Partial<KnowledgeSourceConfig>[] = [],
): KnowledgeSourceConfig[] {
	const merged = shared.map((entry) => ({ ...entry, enabled: entry.enabled ?? false }));
	for (const item of local) {
		if (!item.name) continue;
		const index = merged.findIndex((existing) => existing.name === item.name);
		if (index >= 0) {
			const prev = merged[index]!;
			merged[index] = {
				...prev,
				...item,
				headers: item.headers || prev.headers ? { ...prev.headers, ...item.headers } : undefined,
				enabled: item.enabled ?? prev.enabled ?? false,
			};
		} else {
			merged.push({ ...item, enabled: item.enabled ?? false } as KnowledgeSourceConfig);
		}
	}
	return merged;
}

function mergeConnectors(shared?: ConnectorsConfig, local?: ConnectorsConfig): ConnectorsConfig {
	const searxng: SearxngConfig = { enabled: false, ...shared?.searxng, ...local?.searxng };
	const webFetch: WebFetchConfig = { enabled: false, ...shared?.webFetch, ...local?.webFetch };
	const learnHarnessHeaders = shared?.learnHarness?.headers || local?.learnHarness?.headers
		? { ...shared?.learnHarness?.headers, ...local?.learnHarness?.headers }
		: undefined;
	const learnHarness: LearnHarnessConfig = {
		enabled: false,
		...shared?.learnHarness,
		...local?.learnHarness,
		...(learnHarnessHeaders ? { headers: learnHarnessHeaders } : {}),
	};
	return {
		searxng,
		webFetch,
		knowledge: mergeKnowledgeSources(shared?.knowledge, local?.knowledge),
		learnHarness,
	};
}

/** Resolves `"$ENV:NAME"` header values from environment variables. */
export function resolveConnectorHeaders(
	headers?: Record<string, string>,
	env: Record<string, string | undefined> = process.env,
): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [key, value] of Object.entries(headers ?? {})) {
		if (value.startsWith("$ENV:")) {
			const name = value.slice(5).trim();
			const resolved = env[name];
			if (!resolved) throw new Error(`Missing environment variable ${name} for connector header "${key}".`);
			out[key] = resolved;
		} else {
			out[key] = value;
		}
	}
	return out;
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

function mergeMcpServers(
	shared: readonly McpLibraryServer[] = [],
	local: readonly Partial<McpLibraryServer>[] = [],
): McpLibraryServer[] {
	const merged: McpLibraryServer[] = shared.map((entry) => ({
		...entry,
		command: entry.command ?? "",
		args: entry.args ?? [],
		enabled: entry.enabled ?? true,
	}));
	for (const item of local) {
		if (!item.name) continue;
		const index = merged.findIndex((existing) => existing.name === item.name);
		if (index >= 0) {
			const prev = merged[index]!;
			const env = item.env || prev.env ? { ...prev.env, ...item.env } : undefined;
			const envKeys = item.envKeys ?? prev.envKeys;
			merged[index] = {
				...prev,
				...item,
				command: item.command ?? prev.command ?? "",
				args: item.args ?? prev.args ?? [],
				...(env ? { env } : {}),
				...(envKeys ? { envKeys } : {}),
				enabled: item.enabled ?? prev.enabled ?? true,
			};
		} else {
			merged.push({
				...item,
				command: item.command ?? "",
				args: item.args ?? [],
				enabled: item.enabled ?? true,
			} as McpLibraryServer);
		}
	}
	return merged;
}

export function sanitizeMcpLibrary(servers: readonly McpLibraryServer[] = []): McpLibraryInfo[] {
	return servers.map((server) => {
		const keys = [...new Set([...(server.envKeys ?? []), ...Object.keys(server.env ?? {})])];
		return {
			name: server.name,
			command: server.command ?? "",
			args: server.args ?? [],
			...(server.url ? { url: server.url } : {}),
			enabled: server.enabled ?? true,
			...(keys.length > 0 ? { envKeys: keys } : {}),
		};
	});
}

function mergeHosts(
	shared: Record<string, HostConfig> = {},
	local: Record<string, HostConfig> = {},
): Record<string, HostConfig> | undefined {
	const merged: Record<string, HostConfig> = {};
	for (const source of [shared, local]) {
		for (const [name, entry] of Object.entries(source)) {
			if (!entry || typeof entry !== "object") continue;
			if (Object.hasOwn(entry, "password")) {
				throw new Error(`Host "${name}" must not store a password; use an alias in ~/.ssh/config.`);
			}
			const prev = merged[name] ?? {};
			merged[name] = {
				...prev,
				...entry,
				...((entry.allow ?? prev.allow) ? { allow: entry.allow ?? prev.allow } : {}),
			};
		}
	}
	return Object.keys(merged).length > 0 ? merged : undefined;
}

function mergeCloud(shared?: CloudConfig, local?: Partial<CloudConfig>): CloudConfig | undefined {
	if (!shared && !local) return undefined;
	const provider = local?.provider ?? shared?.provider ?? "copilot-cli";
	const copilot = shared?.copilot || local?.copilot ? { ...shared?.copilot, ...local?.copilot } : undefined;
	const gemini = shared?.gemini || local?.gemini ? { ...shared?.gemini, ...local?.gemini } as CloudConfig["gemini"] : undefined;
	const githubModels = shared?.githubModels || local?.githubModels ? { ...shared?.githubModels, ...local?.githubModels } as CloudConfig["githubModels"] : undefined;
	const redaction = normalizeRedactionConfig({
		kinds: { ...shared?.redaction?.kinds, ...local?.redaction?.kinds },
		words: local?.redaction?.words ?? shared?.redaction?.words,
		keep: local?.redaction?.keep ?? shared?.redaction?.keep,
	});
	return {
		provider,
		enabled: (local?.enabled ?? shared?.enabled) === true,
		...(copilot ? { copilot } : {}),
		...(gemini ? { gemini } : {}),
		...(githubModels ? { githubModels } : {}),
		redaction,
	};
}

export async function loadConfig(root: string, configLocal?: string): Promise<Config> {
	const shared = JSON.parse(await readFile(path.join(root, "config.json"), "utf8")) as Config;
	const local = await readLocalConfig(configLocal ?? path.join(root, "config.local.json"));
	const servers: Record<string, ServerConfig> = { ...shared.servers };
	for (const [id, server] of Object.entries(local.servers ?? {})) servers[id] = { ...servers[id], ...server };
	const hosts = mergeHosts(shared.hosts, local.hosts);
	const draftServer = local.draftServer ?? shared.draftServer;
	const cloud = mergeCloud(shared.cloud, local.cloud);
	return {
		servers,
		...(draftServer ? { draftServer } : {}),
		gtkwave: local.gtkwave ?? shared.gtkwave,
		wireshark: local.wireshark ?? shared.wireshark,
		commands: { ...shared.commands, ...local.commands },
		vivado: { ...shared.vivado, ...local.vivado },
		...(hosts ? { hosts } : {}),
		...(local.mcpEnv ? { mcpEnv: local.mcpEnv } : {}),
		mcpServers: mergeMcpServers(shared.mcpServers, local.mcpServers),
		connectors: { ...mergeConnectors(shared.connectors, local.connectors), library: libraryConfig(local.connectors?.library?.embed, servers, knowledgeDir(root, configLocal)) },
		...(cloud ? { cloud } : {}),
	};
}

/** The library folder plus the embedding setup, when the saved server still exists in config.json. */
function libraryConfig(embed: { server: string; model: string } | undefined, servers: Record<string, ServerConfig>, dir: string): NonNullable<ConnectorsConfig["library"]> {
	const server = embed?.model ? servers[embed.server] : undefined;
	if (!embed || !server) return { dir };
	return { dir, embed: { server: embed.server, model: embed.model, baseUrl: server.baseUrl, ...(server.apiKey ? { apiKey: server.apiKey } : {}) } };
}

/**
 * Saves the knowledge library's embedding model in config.local.json. An empty server or model is saved as
 * `{ server: "", model: "" }`: turned off on purpose, so the automatic choice (auto-embed.ts) leaves it off.
 * With onlyIfUnset, nothing is written when a choice (or "off") is already saved.
 */
export async function saveKnowledgeEmbedding(configLocalPath: string, server: string, model: string, onlyIfUnset = false): Promise<boolean> {
	return serializePerFile(configLocalPath, async () => {
		const local = await readLocalConfig(configLocalPath);
		if (onlyIfUnset && local.connectors?.library?.embed) return false;
		const library = local.connectors?.library ?? {};
		const connectors = { ...local.connectors, library: { ...library, embed: server && model ? { server, model } : { server: "", model: "" } } } as ConnectorsConfig;
		await writeTextAtomic(configLocalPath, JSON.stringify({ ...local, connectors }, null, "\t") + "\n");
		return true;
	});
}

/** True when config.local.json holds an embedding choice, including "off". */
export async function hasKnowledgeEmbeddingChoice(configLocalPath: string): Promise<boolean> {
	return Boolean((await readLocalConfig(configLocalPath)).connectors?.library?.embed);
}

export async function setServerDraftModel(
	root: string,
	serverId: string,
	draftModel: string,
	configLocal?: string,
): Promise<void> {
	const file = configLocal ?? path.join(root, "config.local.json");
	const local = await readLocalConfig(file);
	const servers = { ...(local.servers ?? {}) };
	const current = servers[serverId] ?? ({} as ServerConfig);
	const trimmed = draftModel.trim();
	const updatedServer = { ...current } as ServerConfig;
	if (trimmed) updatedServer.draftModel = trimmed;
	else delete updatedServer.draftModel;
	servers[serverId] = updatedServer;
	const updated: Partial<Config> = { ...local, servers };
	await mkdir(path.dirname(file), { recursive: true });
	await writeFile(file, `${JSON.stringify(updated, null, "\t")}\n`, "utf8");
}

export async function loadMcpLibrary(root?: string, configLocal?: string): Promise<McpLibraryServer[]> {
	if (root) {
		try {
			return (await loadConfig(root, configLocal)).mcpServers ?? [];
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
	}
	if (!configLocal) return [];
	const local = await readLocalConfig(configLocal);
	return mergeMcpServers([], local.mcpServers);
}

export async function loadConnectors(root?: string, configLocal?: string): Promise<ConnectorsConfig | undefined> {
	if (root) {
		try {
			return (await loadConfig(root, configLocal)).connectors;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
	}
	if (!configLocal) return undefined;
	const local = await readLocalConfig(configLocal);
	return mergeConnectors(undefined, local.connectors);
}

/** The web_search server address as new sessions will see it (shared config plus local override). */
export async function loadSearxngSettings(root?: string, configLocal?: string): Promise<SearxngConfig> {
	const searxng = (await loadConnectors(root, configLocal))?.searxng;
	return { enabled: searxng?.enabled === true, ...(searxng?.url ? { url: searxng.url } : {}) };
}

/** Save the SearXNG URL in config.local.json; other local settings stay as they are. */
export async function saveSearxngUrl(configLocalPath: string, url: string): Promise<void> {
	await serializePerFile(configLocalPath, async () => {
		const local = await readLocalConfig(configLocalPath);
		const connectors = { ...local.connectors, searxng: { ...local.connectors?.searxng, url } } as ConnectorsConfig;
		await writeTextAtomic(configLocalPath, JSON.stringify({ ...local, connectors }, null, "\t") + "\n");
	});
}

/** The web_fetch proxy saved in Settings ("" when none). */
export async function loadWebFetchProxy(root?: string, configLocal?: string): Promise<{ proxy: string }> {
	return { proxy: (await loadConnectors(root, configLocal))?.webFetch?.proxy ?? "" };
}

/** Save the web_fetch proxy in config.local.json; "" removes it. Other local settings stay. */
export async function saveWebFetchProxy(configLocalPath: string, proxy: string): Promise<void> {
	await serializePerFile(configLocalPath, async () => {
		const local = await readLocalConfig(configLocalPath);
		const { proxy: _old, ...webFetch } = local.connectors?.webFetch ?? {};
		const connectors = { ...local.connectors, webFetch: proxy ? { ...webFetch, proxy } : webFetch } as ConnectorsConfig;
		await writeTextAtomic(configLocalPath, JSON.stringify({ ...local, connectors }, null, "\t") + "\n");
	});
}

export async function readAgentMcpEnv(configLocalPath: string, agentId: string): Promise<Record<string, Record<string, string>>> {
	const local = await readLocalConfig(configLocalPath);
	return local.mcpEnv?.[agentId] ?? {};
}

const writeQueues = new Map<string, Promise<void>>();

function serializePerFile<T = void>(filePath: string, task: () => Promise<T>): Promise<T> {
	const resolved = path.resolve(filePath);
	const key = process.platform === "win32" ? resolved.toLowerCase() : resolved;
	const previous = writeQueues.get(key) ?? Promise.resolve();
	const current = previous.catch(() => {}).then(task);
	writeQueues.set(key, current as Promise<unknown> as Promise<void>);
	void current.finally(() => {
		if (writeQueues.get(key) === (current as Promise<unknown>)) writeQueues.delete(key);
	}).catch(() => {});
	return current;
}

async function writeTextAtomic(filePath: string, content: string): Promise<void> {
	const dir = path.dirname(filePath);
	await mkdir(dir, { recursive: true });
	const tmp = path.join(dir, `.${path.basename(filePath)}.${randomUUID()}.tmp`);
	try {
		await writeFile(tmp, content, "utf8");
		for (let attempt = 0; ; attempt++) {
			try {
				await rename(tmp, filePath);
				break;
			} catch (error) {
				const code = (error as NodeJS.ErrnoException).code;
				if (attempt >= 6 || (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES")) throw error;
				await wait(10 * 2 ** attempt);
			}
		}
	} catch (error) {
		await rm(tmp, { force: true }).catch(() => {});
		throw error;
	}
}

export async function saveMcpLibraryServer(configLocalPath: string, server: McpLibraryServer): Promise<McpLibraryServer> {
	if (typeof server.name !== "string" || !/^[a-z0-9][a-z0-9_]{0,23}$/.test(server.name)) {
		throw new Error("MCP server names must be 1 to 24 lowercase letters, digits or underscores, starting with a letter or digit.");
	}
	const url = typeof server.url === "string" ? server.url.trim() : "";
	if (url) {
		if (!isHttpMcpUrl(url)) throw new Error("MCP server address must start with http:// or https://.");
	} else if (typeof server.command !== "string" || !server.command.trim()) {
		throw new Error("MCP server command must not be empty.");
	}
	const args = Array.isArray(server.args) ? server.args.filter((a): a is string => typeof a === "string") : [];
	const entry: McpLibraryServer = {
		name: server.name,
		command: url ? (typeof server.command === "string" ? server.command.trim() : "") : server.command.trim(),
		args,
		...(url ? { url } : {}),
		...(server.env && Object.keys(server.env).length > 0 ? { env: server.env } : {}),
		...(server.envKeys && server.envKeys.length > 0 ? { envKeys: server.envKeys } : {}),
		enabled: server.enabled ?? true,
	};
	await serializePerFile(configLocalPath, async () => {
		const local = await readLocalConfig(configLocalPath);
		const existing = Array.isArray(local.mcpServers) ? [...local.mcpServers] : [];
		const index = existing.findIndex((item) => item.name === entry.name);
		if (index >= 0) existing[index] = entry;
		else existing.push(entry);
		const updated: Partial<Config> = { ...local, mcpServers: existing };
		await writeTextAtomic(configLocalPath, JSON.stringify(updated, null, "\t") + "\n");
	});
	return entry;
}

export async function saveMcpEnv(configLocalPath: string, agentId: string, serverName: string, env: Record<string, string>): Promise<void> {
	await serializePerFile(configLocalPath, async () => {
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
		await writeTextAtomic(configLocalPath, JSON.stringify(updated, null, "\t") + "\n");
	});
}

export function resolveAgentMcpEntries(
	entries: readonly AgentMcpEntry[] | undefined,
	library: readonly McpLibraryServer[] = [],
): { servers: McpServer[]; problems: string[] } {
	if (!entries?.length) return { servers: [], problems: [] };
	const servers: McpServer[] = [];
	const problems: string[] = [];
	for (const entry of entries) {
		if ("use" in entry && typeof entry.use === "string") {
			const lib = library.find((item) => item.name === entry.use);
			if (!lib) {
				if (entry.enabled !== false) {
					problems.push(`MCP server "${entry.use}" is not in the library.`);
				}
				continue;
			}
			servers.push({
				name: lib.name,
				command: lib.command ?? "",
				args: lib.args ?? [],
				...(lib.url ? { url: lib.url } : {}),
				...(lib.env ? { env: lib.env } : {}),
				...(lib.envKeys ? { envKeys: lib.envKeys } : {}),
				enabled: (entry.enabled ?? true) && (lib.enabled ?? true),
				...(entry.tools !== undefined ? { tools: entry.tools } : {}),
			});
		} else {
			const inline = entry as McpServer;
			servers.push({
				...inline,
				command: inline.command ?? "",
				args: inline.args ?? [],
				enabled: inline.enabled ?? true,
			});
		}
	}
	return { servers, problems };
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

export async function loadCloudSettings(root?: string, configLocal?: string): Promise<CloudSettings> {
	let cloud: Partial<CloudConfig> | undefined;
	if (root) {
		try {
			cloud = (await loadConfig(root, configLocal)).cloud;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
	}
	if (!cloud && configLocal) cloud = (await readLocalConfig(configLocal)).cloud;
	return { enabled: cloud?.enabled === true, provider: cloud?.provider ?? "copilot-cli", redaction: normalizeRedactionConfig(cloud?.redaction) };
}

export async function loadCloudRedaction(root?: string, configLocal?: string): Promise<RedactionConfig> {
	return (await loadCloudSettings(root, configLocal)).redaction;
}

export async function saveCloudSettings(configLocalPath: string, patch: Partial<CloudSettings>): Promise<void> {
	await serializePerFile(configLocalPath, async () => {
		const local = await readLocalConfig(configLocalPath);
		const updated = { ...local, cloud: { ...local.cloud, ...patch } };
		await writeTextAtomic(configLocalPath, JSON.stringify(updated, null, "\t") + "\n");
	});
}

export async function saveCloudRedaction(configLocalPath: string, redaction: Partial<RedactionConfig>): Promise<RedactionConfig> {
	const normalized = normalizeRedactionConfig(redaction);
	await saveCloudSettings(configLocalPath, { redaction: normalized });
	return normalized;
}

/** The beginner guides (first-use tour, Workflow tutorial) are on unless AGENT_BENCH_GUIDES is off, 0, false or no. */
export function guidesEnabled(env: Record<string, string | undefined> = process.env): boolean {
	return !/^(?:off|0|false|no)$/i.test((env.AGENT_BENCH_GUIDES ?? "").trim());
}
