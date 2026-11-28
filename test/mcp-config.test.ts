import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { connectMcp, parseMcpJson, testMcpConnection } from "../src/mcp.ts";
import { readAgentMcpEnv, resolveMcpServersEnv, saveMcpEnv } from "../src/config.ts";

let tmpDir: string;
const fixture = path.resolve("test/fixtures/mcp-echo-server.mjs");

beforeEach(async () => {
	tmpDir = await mkdtemp(path.join(os.tmpdir(), "mcp-config-test-"));
});

afterEach(async () => {
	await rm(tmpDir, { recursive: true, force: true });
});

describe("parseMcpJson", () => {
	it("parses Claude mcpServers and VS Code servers with multiple entries and refuses URL servers", () => {
		const claude = JSON.stringify({
			mcpServers: {
				docs: { command: "node", args: ["docs.js"], env: { API_KEY: "secret1" } },
				"my-lint": { command: "python", args: ["-m", "lint"] },
				remote: { url: "https://example.com/mcp" },
			},
		});
		const cRes = parseMcpJson(claude);
		expect(cRes.servers).toEqual([
			{ name: "docs", command: "node", args: ["docs.js"], env: { API_KEY: "secret1" }, enabled: true },
			{ name: "my_lint", command: "python", args: ["-m", "lint"], enabled: true },
		]);
		expect(cRes.rejected).toEqual([{ name: "remote", reason: "not supported yet" }]);

		const vscode = JSON.stringify({
			servers: {
				sim: { type: "stdio", command: "iverilog-mcp", args: ["--stdio"], env: { TOKEN: "abc" } },
				web: { type: "http", url: "http://localhost:8080/mcp" },
			},
		});
		const vRes = parseMcpJson(vscode);
		expect(vRes.servers).toEqual([
			{ name: "sim", command: "iverilog-mcp", args: ["--stdio"], env: { TOKEN: "abc" }, enabled: true },
		]);
		expect(vRes.rejected).toEqual([{ name: "web", reason: "not supported yet" }]);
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
