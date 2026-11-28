import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import type { ArgSpec, ToolSpec } from "./types.ts";

export interface McpServer {
	name: string;
	command: string;
	args: string[];
	env?: Record<string, string>;
	envKeys?: string[];
	tools?: string[];
	enabled: boolean;
}

export interface ParsedMcpResult {
	servers: McpServer[];
	rejected: { name: string; reason: string }[];
}

function cleanServerName(raw: string): string {
	const cleaned = raw.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+/, "").slice(0, 24);
	return /^[a-z0-9]/.test(cleaned) ? cleaned : `mcp_${cleaned}`.slice(0, 24);
}

export function parseMcpJson(raw: string): ParsedMcpResult {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		throw new Error("Invalid JSON.");
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		throw new Error("Expected a JSON object.");
	}
	const obj = parsed as Record<string, unknown>;
	const entries = (obj.mcpServers && typeof obj.mcpServers === "object" && !Array.isArray(obj.mcpServers))
		? obj.mcpServers as Record<string, unknown>
		: (obj.servers && typeof obj.servers === "object" && !Array.isArray(obj.servers))
			? obj.servers as Record<string, unknown>
			: undefined;
	if (!entries) {
		throw new Error('Expected "mcpServers" (Claude) or "servers" (VS Code).');
	}
	const servers: McpServer[] = [];
	const rejected: { name: string; reason: string }[] = [];
	const seen = new Set<string>();
	for (const [rawName, val] of Object.entries(entries)) {
		if (!val || typeof val !== "object" || Array.isArray(val)) continue;
		const item = val as Record<string, unknown>;
		if (typeof item.url === "string" || item.type === "http" || item.type === "sse") {
			rejected.push({ name: rawName, reason: "not supported yet" });
			continue;
		}
		if (typeof item.command !== "string" || !item.command.trim()) {
			rejected.push({ name: rawName, reason: "missing command" });
			continue;
		}
		const name = cleanServerName(rawName);
		if (seen.has(name)) {
			rejected.push({ name: rawName, reason: "duplicate server name" });
			continue;
		}
		seen.add(name);
		const args = Array.isArray(item.args) ? item.args.filter((a): a is string => typeof a === "string") : [];
		let env: Record<string, string> | undefined;
		if (item.env && typeof item.env === "object" && !Array.isArray(item.env)) {
			const cleanEnv: Record<string, string> = {};
			for (const [k, v] of Object.entries(item.env as Record<string, unknown>)) {
				if (typeof v === "string") cleanEnv[k] = v;
			}
			if (Object.keys(cleanEnv).length) env = cleanEnv;
		}
		servers.push({
			name,
			command: item.command.trim(),
			args,
			...(env ? { env } : {}),
			enabled: true,
		});
	}
	return { servers, rejected };
}

interface Connection { client: Client; transport: StdioClientTransport; }
const persistent = new Set<Connection>();
let watchingExit = false;

function keepUntilExit(connection: Connection): void {
	persistent.add(connection);
	if (watchingExit) return;
	watchingExit = true;
	process.once("exit", () => {
		// Exit handlers cannot await the SDK's asynchronous close.
		for (const { transport } of persistent) {
			if (transport.pid !== null) try { process.kill(transport.pid); } catch { /* Already exited. */ }
		}
	});
	for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143]] as const) {
		process.once(signal, () => {
			void Promise.allSettled([...persistent].map(({ client }) => client.close())).finally(() => process.exit(code));
		});
	}
}

const reason = (error: unknown) => error instanceof Error ? error.message : String(error);
function cut(text: string): string {
	return text.length > 2000 ? `${text.slice(0, 1987)}\n(output cut)` : text;
}

function toolSpec(server: string, tool: Tool, client: Client): ToolSpec {
	const jsonArgs = new Set<string>();
	const args: ArgSpec[] = Object.entries(tool.inputSchema.properties ?? {}).map(([name, value]) => {
		const property = value && typeof value === "object" ? value as Record<string, unknown> : {};
		const primitive = property.type === "string" || property.type === "number" || property.type === "integer";
		if (!primitive) jsonArgs.add(name);
		const description = typeof property.description === "string" ? property.description : "";
		return {
			name,
			type: property.type === "number" || property.type === "integer" ? "number" : "string",
			required: tool.inputSchema.required?.includes(name) ?? false,
			help: primitive ? description.slice(0, 60) : `${description.slice(0, 53)}${description ? " " : ""}(JSON)`,
		};
	});
	const description = (tool.description ?? "").replace(/\s+/g, " ").trim();
	return {
		name: `${server}_${tool.name.replace(/[^A-Za-z0-9_]/g, "_")}`,
		summary: (description.match(/^.*?[.!?](?:\s|$)/)?.[0]?.trim() ?? description).slice(0, 120),
		args,
		async run(input, ctx) {
			const values: Record<string, unknown> = { ...input };
			for (const name of jsonArgs) {
				if (input[name] === undefined) continue;
				try { values[name] = JSON.parse(String(input[name])); }
				catch { return { ok: false, text: `Argument "${name}" must contain valid JSON.` }; }
			}
			try {
				const result = CallToolResultSchema.parse(await client.callTool({ name: tool.name, arguments: values }, undefined, { timeout: 60_000, signal: ctx.signal }));
				const text = result.content.filter((item) => item.type === "text").map((item) => item.text).join("\n");
				return { ok: !result.isError, text: cut(text) };
			} catch (error) { return { ok: false, text: cut(reason(error)) }; }
		},
	};
}

export async function connectMcp(servers: readonly McpServer[], options: { cwd?: string; closeOnExit?: boolean; reservedNames?: readonly string[] } = {}): Promise<{ tools: ToolSpec[]; problems: string[]; close(): Promise<void> }> {
	const tools: ToolSpec[] = [];
	const problems: string[] = [];
	const connections: Connection[] = [];
	const names = new Set(options.reservedNames);
	for (const server of servers) {
		if (!server.enabled) continue;
		const client = new Client({ name: "agent-bench", version: "1" });
		const transport = new StdioClientTransport({ command: server.command, args: server.args, env: server.env, cwd: options.cwd, stderr: "ignore" });
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			if (!/^[a-z0-9][a-z0-9_]{0,23}$/.test(server.name)) throw new Error("Invalid server name.");
			const listed = await Promise.race([
				(async () => {
					await client.connect(transport, { timeout: 10_000 });
					const all: Tool[] = [];
					let cursor: string | undefined;
					do {
						const page = await client.listTools(cursor ? { cursor } : undefined, { timeout: 10_000 });
						all.push(...page.tools);
						cursor = page.nextCursor;
					} while (cursor);
					return all;
				})(),
				new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error("Timed out after 10 s.")), 10_000); }),
			]);
			const filtered = server.tools !== undefined ? listed.filter((tool) => server.tools!.includes(tool.name)) : listed;
			const specs = filtered.slice(0, 12).map((tool) => toolSpec(server.name, tool, client));
			const ownNames = new Set<string>();
			for (const spec of specs) {
				if (names.has(spec.name) || ownNames.has(spec.name)) throw new Error(`Tool name "${spec.name}" is already in use.`);
				ownNames.add(spec.name);
			}
			for (const name of ownNames) names.add(name);
			tools.push(...specs);
			if (filtered.length > 12) problems.push(`MCP server "${server.name}" has ${filtered.length} tools; only the first 12 are used to keep the prompt small.`);
			const connection = { client, transport };
			connections.push(connection);
			if (options.closeOnExit) keepUntilExit(connection);
		} catch (error) {
			problems.push(`MCP server "${server.name}" could not start: ${reason(error)}`);
			await client.close().catch(() => {});
			await transport.close().catch(() => {});
		} finally { clearTimeout(timer); }
	}
	return {
		tools, problems,
		async close() {
			await Promise.allSettled(connections.splice(0).map(async (connection) => {
				persistent.delete(connection);
				await connection.client.close();
			}));
		},
	};
}

function oneLine(text: string | undefined): string {
	return (text ?? "").split(/\r?\n/)[0]?.replace(/\s+/g, " ").trim().slice(0, 120) ?? "";
}

export async function testMcpConnection(
	server: McpServer,
	options: { cwd?: string; timeoutMs?: number } = {},
): Promise<{ tools: { name: string; description: string }[] }> {
	const timeoutMs = options.timeoutMs ?? 20_000;
	if (!/^[a-z0-9][a-z0-9_]{0,23}$/.test(server.name)) throw new Error("Invalid server name.");
	if (!server.command.trim()) throw new Error("MCP server command must not be empty.");
	const client = new Client({ name: "agent-bench-test", version: "1" });
	const transport = new StdioClientTransport({
		command: server.command,
		args: server.args,
		env: server.env,
		cwd: options.cwd,
		stderr: "ignore",
	});
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		const listed = await Promise.race([
			(async () => {
				await client.connect(transport, { timeout: timeoutMs });
				const all: Tool[] = [];
				let cursor: string | undefined;
				do {
					const page = await client.listTools(cursor ? { cursor } : undefined, { timeout: timeoutMs });
					all.push(...page.tools);
					cursor = page.nextCursor;
				} while (cursor);
				return all;
			})(),
			new Promise<never>((_resolve, reject) => {
				timer = setTimeout(() => reject(new Error(`Timed out after ${Math.round(timeoutMs / 1000)} s.`)), timeoutMs);
			}),
		]);
		return {
			tools: listed.map((tool) => ({ name: tool.name, description: oneLine(tool.description) })),
		};
	} finally {
		clearTimeout(timer);
		await client.close().catch(() => {});
		await transport.close().catch(() => {});
	}
}
