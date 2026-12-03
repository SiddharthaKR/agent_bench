import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { connectMcp, parseMcpJson, testMcpConnection } from "../src/mcp.ts";
import { loadConfig, readAgentMcpEnv, resolveAgentMcpEntries, resolveMcpServersEnv, sanitizeMcpLibrary, saveMcpEnv, saveMcpLibraryServer } from "../src/config.ts";
import { createAppServer } from "../src/server/http.ts";
import type { Engine } from "../src/shared/engine.ts";
import { start as startHttpFixture } from "./fixtures/mcp-http-server.mjs";

let tmpDir: string;
const fixture = path.resolve("test/fixtures/mcp-echo-server.mjs");

beforeEach(async () => {
	tmpDir = await mkdtemp(path.join(os.tmpdir(), "mcp-config-test-"));
});

afterEach(async () => {
	await rm(tmpDir, { recursive: true, force: true });
});

describe("parseMcpJson", () => {
	it("parses stdio and http URL servers, copies headers into env, and rejects SSE or non-http URLs", () => {
		const claude = JSON.stringify({
			mcpServers: {
				docs: { command: "node", args: ["docs.js"], env: { API_KEY: "secret1" } },
				"my-lint": { command: "python", args: ["-m", "lint"] },
				remote: { url: "https://example.com/mcp", headers: { Authorization: "Bearer tok" } },
				old_sse: { type: "sse", url: "http://localhost:9000/sse" },
			},
		});
		const cRes = parseMcpJson(claude);
		expect(cRes.servers).toEqual([
			{ name: "docs", command: "node", args: ["docs.js"], env: { API_KEY: "secret1" }, enabled: true },
			{ name: "my_lint", command: "python", args: ["-m", "lint"], enabled: true },
			{ name: "remote", command: "", args: [], url: "https://example.com/mcp", env: { Authorization: "Bearer tok" }, enabled: true },
		]);
		expect(cRes.rejected).toEqual([
			{ name: "old_sse", reason: "SSE is not supported; use the server's HTTP address" },
		]);

		const vscode = JSON.stringify({
			servers: {
				sim: { type: "stdio", command: "iverilog-mcp", args: ["--stdio"], env: { TOKEN: "abc" } },
				web: { type: "http", url: "http://127.0.0.1:8080/mcp" },
				stream: { type: "streamable-http", url: "http://127.0.0.1:8081/mcp" },
				bad_scheme: { url: "ftp://example.com/mcp" },
			},
		});
		const vRes = parseMcpJson(vscode);
		expect(vRes.servers).toEqual([
			{ name: "sim", command: "iverilog-mcp", args: ["--stdio"], env: { TOKEN: "abc" }, enabled: true },
			{ name: "web", command: "", args: [], url: "http://127.0.0.1:8080/mcp", enabled: true },
			{ name: "stream", command: "", args: [], url: "http://127.0.0.1:8081/mcp", enabled: true },
		]);
		expect(vRes.rejected).toEqual([
			{ name: "bad_scheme", reason: "address must start with http:// or https://" },
		]);
	});
});

describe("mcpEnv in config.local.json", () => {
	it("writes env values to config.local.json and reads them back without touching agent.json", async () => {
		const localPath = path.join(tmpDir, "config.local.json");
		const agentDir = path.join(tmpDir, "agents", "coder");
		await mkdir(agentDir, { recursive: true });
		const agentJsonPath = path.join(agentDir, "agent.json");
		await writeFile(agentJsonPath, JSON.stringify({
			name: "Coder",
			tools: ["read_file"],
			mcp: [{ name: "docs", command: "node", args: [], enabled: true, envKeys: ["API_KEY"] }],
		}));

		await saveMcpEnv(localPath, "coder", "docs", { API_KEY: "super-secret" });
		const localRaw = JSON.parse(await readFile(localPath, "utf8"));
		expect(localRaw.mcpEnv.coder.docs).toEqual({ API_KEY: "super-secret" });
		expect(await readFile(agentJsonPath, "utf8")).not.toContain("super-secret");

		const envMap = await readAgentMcpEnv(localPath, "coder");
		expect(envMap.docs).toEqual({ API_KEY: "super-secret" });

		const resolved = await resolveMcpServersEnv(
			[{ name: "docs", command: "node", args: [], enabled: true }],
			"coder",
			localPath,
		);
		expect(resolved[0]!.env).toEqual({ API_KEY: "super-secret" });
	});
});

describe("tool allowlist and testMcpConnection", () => {
	it("filters MCP tools using the server's tools allowlist", async () => {
		const conn = await connectMcp([
			{ name: "docs", command: process.execPath, args: [fixture], enabled: true, tools: ["echo", "add"] },
		]);
		try {
			expect(conn.problems).toEqual([]);
			expect(conn.tools.map((t) => t.name)).toEqual(["docs_echo", "docs_add"]);
		} finally {
			await conn.close();
		}
	}, 20_000);

	it("tests connection against a tiny fake stdio server and times out when a server never answers", async () => {
		const fakeServer = path.join(tmpDir, "fake-mcp.mjs");
		await writeFile(fakeServer, [
			'import { createInterface } from "node:readline";',
			'const rl = createInterface({ input: process.stdin });',
			'rl.on("line", (line) => {',
			'  const msg = JSON.parse(line);',
			'  if (msg.method === "initialize") {',
			'    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } } }) + "\\n");',
			'  } else if (msg.method === "tools/list") {',
			'    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "ping", description: "Ping the server.\\nMore details.", inputSchema: { type: "object" } }] } }) + "\\n");',
			'  }',
			'});',
		].join("\n"));

		const res = await testMcpConnection({ name: "fake", command: process.execPath, args: [fakeServer], enabled: true });
		expect(res.tools).toEqual([{ name: "ping", description: "Ping the server." }]);

		const hungServer = path.join(tmpDir, "hung-mcp.mjs");
		await writeFile(hungServer, "setInterval(() => {}, 60000);");
		await expect(
			testMcpConnection({ name: "hung", command: process.execPath, args: [hungServer], enabled: true }, { timeoutMs: 300 }),
		).rejects.toThrow(/timed out/i);
	}, 20_000);
});

describe("a broken config.local.json is never overwritten", () => {
	it("refuses to save MCP env and leaves the file exactly as it was", async () => {
		const dir = await mkdtemp(path.join(os.tmpdir(), "mcp-broken-"));
		const file = path.join(dir, "config.local.json");
		const broken = '{ "servers": { "office": { "model": "my-model", }, } }'; // trailing commas from a hand edit
		await writeFile(file, broken);
		await expect(saveMcpEnv(file, "fpga", "docs", { TOKEN: "x" })).rejects.toThrow(/could not be read/);
		expect(await readFile(file, "utf8")).toBe(broken);
		await rm(dir, { recursive: true, force: true });
	});
});

describe("shared mcpServers library", () => {
	it("loads config.json default [] and merges local mcpServers by name", async () => {
		const root = path.join(tmpDir, "app");
		await mkdir(root, { recursive: true });
		await writeFile(path.join(root, "config.json"), JSON.stringify({
			servers: {},
			commands: {},
			mcpServers: [
				{ name: "docs", command: "node", args: ["shared.js"], env: { SHARED: "1" }, enabled: true },
				{ name: "lint", command: "python", args: ["-m", "lint"], enabled: true },
			],
		}));
		await writeFile(path.join(root, "config.local.json"), JSON.stringify({
			mcpServers: [
				{ name: "docs", args: ["local.js"], env: { API_KEY: "top-secret" }, enabled: false },
				{ name: "search", command: "npx", args: ["-y", "search-mcp"] },
			],
		}));

		const cfg = await loadConfig(root);
		expect(cfg.mcpServers).toEqual([
			{ name: "docs", command: "node", args: ["local.js"], env: { SHARED: "1", API_KEY: "top-secret" }, enabled: false },
			{ name: "lint", command: "python", args: ["-m", "lint"], enabled: true },
			{ name: "search", command: "npx", args: ["-y", "search-mcp"], enabled: true },
		]);

		const sanitized = sanitizeMcpLibrary(cfg.mcpServers);
		expect(sanitized).toEqual([
			{ name: "docs", command: "node", args: ["local.js"], enabled: false, envKeys: ["SHARED", "API_KEY"] },
			{ name: "lint", command: "python", args: ["-m", "lint"], enabled: true },
			{ name: "search", command: "npx", args: ["-y", "search-mcp"], enabled: true },
		]);
		expect(JSON.stringify(sanitized)).not.toContain("top-secret");
	});

	it("saves a new server to config.local.json and serves sanitized library over HTTP", async () => {
		const root = path.join(tmpDir, "web-app");
		await mkdir(root, { recursive: true });
		await writeFile(path.join(root, "config.json"), JSON.stringify({ servers: {}, commands: {}, mcpServers: [] }));
		const localPath = path.join(root, "config.local.json");
		await saveMcpLibraryServer(localPath, {
			name: "docs",
			command: "node",
			args: ["docs.js"],
			env: { SECRET_TOKEN: "hidden-value" },
			enabled: true,
		});

		const server = createAppServer({} as Engine, { root, configLocalPath: localPath });
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		try {
			const addr = server.address();
			if (!addr || typeof addr === "string") throw new Error("Missing address");
			const base = `http://127.0.0.1:${addr.port}`;

			const listRes = await fetch(`${base}/api/mcp-servers`);
			expect(listRes.status).toBe(200);
			const listBody = await listRes.json();
			expect(listBody).toEqual([
				{ name: "docs", command: "node", args: ["docs.js"], enabled: true, envKeys: ["SECRET_TOKEN"] },
			]);
			expect(JSON.stringify(listBody)).not.toContain("hidden-value");

			const postRes = await fetch(`${base}/api/mcp-servers`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ name: "echo", command: "node", args: ["echo.js"], env: { KEY: "another-secret" } }),
			});
			expect(postRes.status).toBe(200);
			const postBody = await postRes.json();
			expect(postBody).toEqual({ name: "echo", command: "node", args: ["echo.js"], enabled: true, envKeys: ["KEY"] });
			expect(JSON.stringify(postBody)).not.toContain("another-secret");

			const savedLocal = JSON.parse(await readFile(localPath, "utf8"));
			expect(savedLocal.mcpServers).toHaveLength(2);
			expect(savedLocal.mcpServers[1].env).toEqual({ KEY: "another-secret" });
		} finally {
			await new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); });
		}
	});

	it("resolves agent use entries from the library, keeps inline entries, and reports unknown names", () => {
		const library = [
			{ name: "docs", command: "node", args: ["docs.js"], env: { KEY: "secret" }, enabled: true },
			{ name: "off", command: "node", args: ["off.js"], enabled: false },
		];
		const resolved = resolveAgentMcpEntries([
			{ use: "docs", enabled: true, tools: ["search"] },
			{ use: "off", enabled: true },
			{ use: "missing_srv", enabled: true },
			{ use: "disabled_missing", enabled: false },
			{ name: "inline", command: "python", args: ["srv.py"], enabled: true },
		], library);

		expect(resolved.servers).toEqual([
			{ name: "docs", command: "node", args: ["docs.js"], env: { KEY: "secret" }, enabled: true, tools: ["search"] },
			{ name: "off", command: "node", args: ["off.js"], enabled: false },
			{ name: "inline", command: "python", args: ["srv.py"], enabled: true },
		]);
		expect(resolved.problems).toEqual(['MCP server "missing_srv" is not in the library.']);
	});

	it("keeps url through mergeMcpServers, sanitizeMcpLibrary, saveMcpLibraryServer, HTTP API, and resolveAgentMcpEntries", async () => {
		const root = path.join(tmpDir, "url-lib");
		await mkdir(root, { recursive: true });
		await writeFile(path.join(root, "config.json"), JSON.stringify({
			servers: {},
			commands: {},
			mcpServers: [
				{ name: "doc_search", command: "", url: "http://127.0.0.1:8080/mcp/doc-search", env: { Authorization: "Bearer shared" } },
			],
		}));
		const localPath = path.join(root, "config.local.json");
		await writeFile(localPath, JSON.stringify({
			mcpServers: [
				{ name: "doc_search", env: { Authorization: "Bearer local-secret" } },
			],
		}));

		const cfg = await loadConfig(root);
		expect(cfg.mcpServers).toEqual([
			{ name: "doc_search", command: "", args: [], url: "http://127.0.0.1:8080/mcp/doc-search", env: { Authorization: "Bearer local-secret" }, enabled: true },
		]);
		const sanitized = sanitizeMcpLibrary(cfg.mcpServers);
		expect(sanitized).toEqual([
			{ name: "doc_search", command: "", args: [], url: "http://127.0.0.1:8080/mcp/doc-search", enabled: true, envKeys: ["Authorization"] },
		]);
		expect(JSON.stringify(sanitized)).not.toContain("local-secret");

		await expect(saveMcpLibraryServer(localPath, { name: "empty", command: "", args: [] })).rejects.toThrow("MCP server command must not be empty.");
		await expect(saveMcpLibraryServer(localPath, { name: "bad_url", command: "", args: [], url: "ftp://example.com/mcp" })).rejects.toThrow("MCP server address must start with http:// or https://.");

		const saved = await saveMcpLibraryServer(localPath, { name: "parts", command: "", args: [], url: "https://parts.local/mcp" });
		expect(saved).toEqual({ name: "parts", command: "", args: [], url: "https://parts.local/mcp", enabled: true });

		const resolved = resolveAgentMcpEntries([{ use: "doc_search", enabled: true }], cfg.mcpServers);
		expect(resolved.problems).toEqual([]);
		expect(resolved.servers).toEqual([
			{ name: "doc_search", command: "", args: [], url: "http://127.0.0.1:8080/mcp/doc-search", env: { Authorization: "Bearer local-secret" }, enabled: true },
		]);

		const srv = await startHttpFixture();
		await saveMcpLibraryServer(localPath, { name: "web_api", command: "", args: [], url: srv.url, env: { Authorization: "Bearer route-lib" } });
		const agentsDir = path.join(root, "agents");
		await mkdir(path.join(agentsDir, "one"), { recursive: true });
		const app = createAppServer({} as Engine, { root, configLocalPath: localPath, agentsDir });
		await new Promise<void>((resolve) => app.listen(0, "127.0.0.1", resolve));
		try {
			const addr = app.address();
			if (!addr || typeof addr === "string") throw new Error("Missing address");
			const postRes = await fetch(`http://127.0.0.1:${addr.port}/api/mcp-servers`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ name: "web_api2", url: "http://127.0.0.1:9000/mcp" }),
			});
			expect(postRes.status).toBe(200);
			expect(await postRes.json()).toEqual({ name: "web_api2", command: "", args: [], url: "http://127.0.0.1:9000/mcp", enabled: true });

			const testRes = await fetch(`http://127.0.0.1:${addr.port}/api/agents/one/mcp/test`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ name: "web_api", url: srv.url }),
			});
			expect(testRes.status).toBe(200);
			expect(await testRes.json()).toEqual({ tools: [{ name: "lookup_part", description: "Look up part stock." }] });
			expect(srv.seenAuth).toContain("Bearer route-lib");
		} finally {
			await new Promise<void>((resolve) => { app.close(() => resolve()); app.closeAllConnections(); });
			await srv.close();
		}
	});
});
