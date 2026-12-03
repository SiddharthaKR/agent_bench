import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { connectMcp, testMcpConnection } from "../src/mcp.ts";
import { loadAgent } from "../src/agent.ts";
import { mkdir, writeFile } from "node:fs/promises";
import type { ToolContext } from "../src/types.ts";
import { start as startHttpFixture } from "./fixtures/mcp-http-server.mjs";

const fixture = path.resolve("test/fixtures/mcp-echo-server.mjs");
const config = { name: "docs", command: process.execPath, args: [fixture], enabled: true };
const ctx: ToolContext = { workspace: process.cwd(), commands: { compile: [], simulate: [] }, exec: async () => { throw new Error("Unused"); } };
const connections: Awaited<ReturnType<typeof connectMcp>>[] = [];
// Discovery alone can take 10 seconds; allow time for process startup and cleanup.
const processTimeout = 30_000;
afterEach(async () => { await Promise.all(connections.splice(0).map((connection) => connection.close())); }, processTimeout);
async function open(args = [fixture]) {
	const connection = await connectMcp([{ ...config, args }]);
	connections.push(connection);
	return connection;
}

it("maps names, summaries and primitive and JSON arguments", async () => {
	const { tools, problems } = await open();
	expect(problems).toEqual([]);
	expect(tools.map((tool) => tool.name)).toEqual(["docs_echo", "docs_add", "docs_search", "docs_fail", "docs_odd_name_"]);
	expect(tools[0]?.summary).toBe("Echo the input.");
	expect(tools[4]?.summary).toHaveLength(120);
	expect(tools[0]?.args).toEqual([{ name: "text", type: "string", required: true, help: "Text to echo" }]);
	expect(tools[1]?.args.map(({ name, type, required }) => ({ name, type, required }))).toEqual([{ name: "a", type: "number", required: true }, { name: "b", type: "number", required: true }]);
	expect(tools[2]?.args[0]).toMatchObject({ type: "string", required: false });
	expect(tools[2]?.args[0]?.help).toMatch(/\(JSON\)$/);
	expect(tools[2]?.args[0]?.help.length).toBeLessThanOrEqual(60);
	expect(tools[4]?.args.every((arg) => arg.type === "string" && arg.help.endsWith("(JSON)"))).toBe(true);
}, processTimeout);

it("calls tools, parses JSON, reports errors and cuts output", async () => {
	const { tools } = await open();
	const call = (name: string, args: Record<string, string | number>) => tools.find((tool) => tool.name === name)!.run(args, ctx);
	expect(await call("docs_echo", { text: "hello" })).toEqual({ ok: true, text: "hello\nend" });
	expect(await call("docs_add", { a: 2, b: 3 })).toEqual({ ok: true, text: "5\nend" });
	expect(await call("docs_search", { filter: '{"kind":"docs"}' })).toEqual({ ok: true, text: '{"kind":"docs"}\nend' });
	expect(await call("docs_search", {})).toEqual({ ok: true, text: "{}\nend" });
	expect(await call("docs_search", { filter: "bad" })).toMatchObject({ ok: false, text: expect.stringContaining("filter") });
	expect(await call("docs_fail", {})).toEqual({ ok: false, text: "Fixture failure" });
	const cut = await call("docs_echo", { text: "x".repeat(2100) });
	expect(cut.text.length).toBeLessThanOrEqual(2000);
	expect(cut.text.endsWith("(output cut)")).toBe(true);
}, processTimeout);

it("skips disabled and failed servers and caps tools", async () => {
	const failed = await connectMcp([{ ...config, command: "missing-mcp-command-123" }, { ...config, enabled: false }]);
	connections.push(failed);
	expect(failed.tools).toEqual([]);
	expect(failed.problems).toEqual([expect.stringMatching(/^MCP server "docs" could not start: /)]);
	const many = await open([fixture, "--many"]);
	expect(many.tools).toHaveLength(12);
	expect(many.problems).toEqual(['MCP server "docs" has 15 tools; only the first 12 are used to keep the prompt small.']);
}, processTimeout);

it("close ends the child process and calls after close return errors", async () => {
	const dir = await mkdtemp(path.join(os.tmpdir(), "mcp-close-"));
	try {
		const pidFile = path.join(dir, "pid");
		const connection = await connectMcp([{ ...config, env: { MCP_PID_FILE: pidFile } }]);
		connections.push(connection);
		const pid = Number(await readFile(pidFile, "utf8"));
		expect(() => process.kill(pid, 0)).not.toThrow();
		await connection.close();
		expect(() => process.kill(pid, 0)).toThrow();
		expect(await connection.tools[0]!.run({ text: "hello" }, ctx)).toMatchObject({ ok: false });
		await connection.close();
	} finally { await rm(dir, { recursive: true, force: true }); }
}, processTimeout);

it("does not start servers while loading an agent", async () => {
	const dir = await mkdtemp(path.join(os.tmpdir(), "mcp-load-"));
	try {
		const agentDir = path.join(dir, "agent");
		await mkdir(agentDir);
		const pidFile = path.join(dir, "pid");
		await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "Test", tools: [], mcp: [{ ...config, env: { MCP_PID_FILE: pidFile } }] }));
		await writeFile(path.join(agentDir, "prompt.md"), "Test.");
		expect((await loadAgent(agentDir)).specs).toEqual([]);
		await expect(readFile(pidFile)).rejects.toThrow();
	} finally { await rm(dir, { recursive: true, force: true }); }
});

it("reports a conflicting tool name without replacing an existing tool", async () => {
	const connection = await connectMcp([config], { reservedNames: ["docs_echo"] });
	connections.push(connection);
	expect(connection.tools).toEqual([]);
	expect(connection.problems).toEqual([expect.stringContaining('Tool name "docs_echo" is already in use.')]);
}, processTimeout);

it("times out tool discovery and ends the stalled server", async () => {
	const dir = await mkdtemp(path.join(os.tmpdir(), "mcp-timeout-"));
	try {
		const pidFile = path.join(dir, "pid");
		const connection = await connectMcp([{ ...config, args: [fixture, "--hang"], env: { MCP_PID_FILE: pidFile } }]);
		connections.push(connection);
		expect(connection.tools).toEqual([]);
		expect(connection.problems[0]).toMatch(/^MCP server "docs" could not start: .*([Tt]ime|[Tt]imed)/);
		const pid = Number(await readFile(pidFile, "utf8"));
		expect(() => process.kill(pid, 0)).toThrow();
	} finally { await rm(dir, { recursive: true, force: true }); }
}, processTimeout);

it("tests and connects to a Streamable HTTP MCP server and sends env as headers", async () => {
	const srv = await startHttpFixture();
	try {
		const listed = await testMcpConnection({ name: "parts", command: "", args: [], url: srv.url, enabled: true });
		expect(listed.tools.map((tool) => tool.name)).toEqual(["lookup_part"]);

		const conn = await connectMcp([
			{ name: "parts", command: "", args: [], url: srv.url, env: { Authorization: "Bearer test" }, enabled: true },
		], { closeOnExit: true });
		connections.push(conn);
		expect(conn.problems).toEqual([]);
		expect(conn.tools.map((tool) => tool.name)).toEqual(["parts_lookup_part"]);

		const res = await conn.tools[0]!.run({ part: "PX-4471" }, ctx);
		expect(res).toEqual({ ok: true, text: "PX-4471: 16-bit FIFO, depth 512, stock 37" });
		expect(srv.seenAuth).toContain("Bearer test");

		await conn.close();
	} finally {
		await srv.close();
	}
}, processTimeout);

it("rejects empty command without url and non-http(s) urls", async () => {
	await expect(testMcpConnection({ name: "parts", command: "", args: [], enabled: true })).rejects.toThrow("MCP server command must not be empty.");
	await expect(testMcpConnection({ name: "parts", command: "", args: [], url: "ftp://127.0.0.1/mcp", enabled: true })).rejects.toThrow("MCP server address must start with http:// or https://.");
	const conn = await connectMcp([{ name: "parts", command: "", args: [], url: "ftp://127.0.0.1/mcp", enabled: true }]);
	expect(conn.tools).toEqual([]);
	expect(conn.problems).toEqual(['MCP server "parts" could not start: MCP server address must start with http:// or https://.']);
});
