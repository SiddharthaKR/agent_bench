import { mkdtemp, readFile, writeFile, mkdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createAgent, deleteAgent, listAgentDetails, readAgentDetail, saveAgent } from "../src/agent-store.ts";
import { loadAgent } from "../src/agent.ts";
import type { AgentUpdate } from "../src/shared/agents.ts";

let dir: string;
beforeEach(async () => { dir = await mkdtemp(path.join(os.tmpdir(), "agents-test-")); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });
function update(): AgentUpdate {
	return { name: "Edited", prompt: "Work carefully.", tools: ["read_file"], skills: [], subagents: [], mcp: [], maxTurns: 25, maxSeconds: null, smallFileLines: 50, trimContext: true };
}
it("round-trips MCP settings while keeping env private and preserving it by name", async () => {
	await createAgent(dir, "one", "One");
	const file = path.join(dir, "one", "agent.json");
	const raw = JSON.parse(await readFile(file, "utf8"));
	await writeFile(file, JSON.stringify({ ...raw, mcp: [{ name: "docs", command: "old", args: [], enabled: true, env: { KEY: "secret" } }] }));
	const mcp = [{ name: "docs", command: "node", args: ["server.js", "two words"], enabled: false }];
	const detail = await saveAgent(dir, "one", { ...update(), mcp });
	expect(detail.mcp).toEqual(mcp);
	expect(JSON.parse(await readFile(file, "utf8")).mcp).toEqual([{ ...mcp[0], env: { KEY: "secret" } }]);
	expect(JSON.stringify(detail)).not.toContain("secret");
	await saveAgent(dir, "one", { ...update(), mcp: [{ ...mcp[0]!, name: "other" }] });
	expect(JSON.parse(await readFile(file, "utf8")).mcp[0]).not.toHaveProperty("env");
});
it.each(["Bad", "a-b", "", "a".repeat(25)])("rejects invalid MCP name %j", async (name) => {
	await createAgent(dir, "one", "One");
	await expect(saveAgent(dir, "one", { ...update(), mcp: [{ name, command: "node", args: [], enabled: true }] })).rejects.toThrow(/MCP/);
});
it("rejects empty commands and duplicate MCP names", async () => {
	await createAgent(dir, "one", "One");
	const server = { name: "docs", command: "node", args: [], enabled: true };
	await expect(saveAgent(dir, "one", { ...update(), mcp: [{ ...server, command: " " }] })).rejects.toThrow(/command/i);
	await expect(saveAgent(dir, "one", { ...update(), mcp: [server, server] })).rejects.toThrow(/MCP/);
});
it("creates file-backed defaults and rejects duplicate and invalid ids", async () => {
	const item = await createAgent(dir, "new-agent", "New agent");
	expect(item.tools.filter((tool) => tool.enabled).map((tool) => tool.name)).toEqual(["read_file", "write_file"]);
	expect(item.skills).toEqual([]);
	expect(item.prompt).toBe("Describe what this agent is for and how it should work.");
	expect(item.promptChars).toBeGreaterThan(item.prompt.length);
	expect(await listAgentDetails(dir)).toEqual([item]);
	await expect(createAgent(dir, "new-agent", "Duplicate")).rejects.toThrow(/exists/);
	for (const id of ["../escape", "A", "a".repeat(33), ""]) await expect(createAgent(dir, id, "Bad")).rejects.toThrow(/id/);
});
it("preserves unknown keys, discovers disabled skills and computes the full prompt", async () => {
	await createAgent(dir, "one", "One");
	await createAgent(dir, "two", "Two");
	await mkdir(path.join(dir, "one", "skills"));
	await writeFile(path.join(dir, "one", "skills", "different-file.md"), "---\nname: practice\ndescription: Useful practice.\nalways: true\n---\nDo the work.");
	const file = path.join(dir, "one", "agent.json");
	const raw = JSON.parse(await readFile(file, "utf8"));
	await writeFile(file, JSON.stringify({ ...raw, custom: { keep: true } }));
	const before = await readAgentDetail(dir, "one");
	expect(before.skills).toEqual([{ name: "practice", description: "Useful practice.", always: true, enabled: false }]);
	const saved = await saveAgent(dir, "one", { ...update(), skills: ["practice"], subagents: ["two"] });
	expect(saved.skills[0]?.enabled).toBe(true);
	expect(saved.subagents).toEqual([{ id: "two", name: "Two", enabled: true }]);
	const text = await readFile(file, "utf8");
	expect(text).toContain('\n\t"name"');
	expect(text.endsWith("\n")).toBe(true);
	expect(JSON.parse(text).custom).toEqual({ keep: true });
	expect(JSON.parse(text)).not.toHaveProperty("maxSeconds");
	expect(saved.promptChars).toBe((await loadAgent(path.join(dir, "one"))).systemPrompt.length);
});
it.each([
	{ name: " " }, { tools: ["missing"] }, { skills: ["missing"] }, { subagents: ["one"] }, { subagents: ["missing"] },
	{ maxTurns: 0 }, { maxTurns: 201 }, { maxTurns: 1.5 }, { maxSeconds: 29 }, { maxSeconds: 7201 },
	{ smallFileLines: -1 }, { smallFileLines: 2001 }, { trimContext: "yes" }, { prompt: null }, { tools: null },
])("rejects invalid updates without changing files: %j", async (invalid) => {
	await createAgent(dir, "one", "One");
	const before = await readAgentDetail(dir, "one");
	await expect(saveAgent(dir, "one", { ...update(), ...invalid } as AgentUpdate)).rejects.toThrow();
	expect(await readAgentDetail(dir, "one")).toEqual(before);
});
it("refuses the last or referenced agent and reports missing agents", async () => {
	await createAgent(dir, "one", "One");
	await expect(deleteAgent(dir, "one")).rejects.toThrow(/last agent/);
	await createAgent(dir, "two", "Two");
	await saveAgent(dir, "two", { ...update(), name: "Two", subagents: ["one"] });
	await expect(deleteAgent(dir, "one")).rejects.toThrow(/Two/);
	await deleteAgent(dir, "two");
	expect((await listAgentDetails(dir)).map((item) => item.id)).toEqual(["one"]);
	await expect(readAgentDetail(dir, "missing")).rejects.toThrow("No such agent.");
});
it("keeps unknown JSON keys even when an update carries extra properties", async () => {
	await createAgent(dir, "one", "One");
	const file = path.join(dir, "one", "agent.json");
	const raw = JSON.parse(await readFile(file, "utf8"));
	await writeFile(file, JSON.stringify({ ...raw, prompt: "Legacy metadata", custom: "Keep" }));
	await saveAgent(dir, "one", { ...update(), custom: "Replace" } as AgentUpdate);
	expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({ prompt: "Legacy metadata", custom: "Keep" });
});
it("lists repo_map and run_workflow as tools and keeps them when the agent is saved", async () => {
	await createAgent(dir, "one", "One");
	const file = path.join(dir, "one", "agent.json");
	const raw = JSON.parse(await readFile(file, "utf8"));
	await writeFile(file, JSON.stringify({ ...raw, tools: ["read_file", "repo_map", "run_workflow"] }));
	const detail = await readAgentDetail(dir, "one");
	const enabled = detail.tools.filter((tool) => tool.enabled).map((tool) => tool.name);
	expect(enabled).toEqual(expect.arrayContaining(["read_file", "repo_map", "run_workflow"]));
	expect(detail.tools.find((tool) => tool.name === "repo_map")?.summary).toBeTruthy();
	await saveAgent(dir, "one", { ...update(), tools: enabled });
	expect(JSON.parse(await readFile(file, "utf8")).tools).toEqual(expect.arrayContaining(["repo_map", "run_workflow"]));
});

it("reads and saves MCP library use entries without copying library command/args into agent.json", async () => {
	await createAgent(dir, "one", "One");
	const library = [{ name: "docs", command: "node", args: ["docs.js"], env: { TOKEN: "secret" }, enabled: true }];
	const saved = await saveAgent(dir, "one", {
		...update(),
		mcp: [{ name: "docs", use: "docs", command: "node", args: ["docs.js"], enabled: true, tools: ["echo"] }],
	}, undefined, { mcpLibrary: library });
	expect(saved.mcp).toEqual([
		{ name: "docs", use: "docs", command: "node", args: ["docs.js"], enabled: true, tools: ["echo"], envKeys: ["TOKEN"] },
	]);
	expect(JSON.stringify(saved)).not.toContain("secret");
	const raw = JSON.parse(await readFile(path.join(dir, "one", "agent.json"), "utf8"));
	expect(raw.mcp).toEqual([{ use: "docs", enabled: true, tools: ["echo"] }]);

	// Unknown library entry does not crash readAgentDetail
	const missingDetail = await readAgentDetail(dir, "one", { mcpLibrary: [] });
	expect(missingDetail.mcp).toEqual([
		{ name: "docs", use: "docs", command: "", args: [], enabled: true, tools: ["echo"], missing: true },
	]);
});

it("groups built-in and research tools with connectorEnabled status and allows project tools when listed", async () => {
	await createAgent(dir, "one", "One");
	const detail = await readAgentDetail(dir, "one", {
		connectors: { searxng: { enabled: true, url: "http://127.0.0.1:8080" }, webFetch: { enabled: false } },
	});
	const readTool = detail.tools.find((t) => t.name === "read_file");
	const repoMap = detail.tools.find((t) => t.name === "repo_map");
	const webSearch = detail.tools.find((t) => t.name === "web_search");
	const webFetch = detail.tools.find((t) => t.name === "web_fetch");
	expect(readTool?.group).toBe("built-in");
	expect(repoMap?.group).toBe("built-in");
	expect(webSearch).toMatchObject({ group: "research", connectorEnabled: true });
	expect(webFetch).toMatchObject({ group: "research", connectorEnabled: false });

	const saved = await saveAgent(dir, "one", { ...update(), tools: ["read_file", "sim"] }, undefined, { extraToolNames: ["sim"] });
	expect(saved.tools.some((t) => t.name === "read_file" && t.enabled)).toBe(true);
});

it("defaults IP pins by agent id and saves the switch independently of its tools", async () => {
	expect(await createAgent(dir, "one", "One")).toHaveProperty("ipPins", false);
	expect(await createAgent(dir, "fpga", "FPGA")).toHaveProperty("ipPins", true);
	const detail = await saveAgent(dir, "fpga", { ...update(), ipPins: false, tools: ["ip_pins"] });
	expect(detail.ipPins).toBe(false);
	expect(detail.tools.filter(tool => tool.enabled).map(tool => tool.name)).toEqual(["ip_pins"]);
	expect(JSON.parse(await readFile(path.join(dir, "fpga", "agent.json"), "utf8")).ipPins).toBe(false);
});

it("defaults compileAfterEdit by agent id and saves the switch to agent.json", async () => {
	expect(await createAgent(dir, "one", "One")).toHaveProperty("compileAfterEdit", false);
	expect(await createAgent(dir, "fpga", "FPGA")).toHaveProperty("compileAfterEdit", true);
	const detail = await saveAgent(dir, "fpga", { ...update(), compileAfterEdit: false });
	expect(detail.compileAfterEdit).toBe(false);
	expect(JSON.parse(await readFile(path.join(dir, "fpga", "agent.json"), "utf8")).compileAfterEdit).toBe(false);
});
