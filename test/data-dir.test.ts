import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";
import { createAgent, listAgentDetails, readAgentDetail, saveAgent } from "../src/agent-store.ts";
import { createEngine } from "../src/engine.ts";

const tempDirs: string[] = [];
async function makeTemp(prefix: string): Promise<string> {
	const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(async () => {
	while (tempDirs.length) await rm(tempDirs.pop()!, { recursive: true, force: true });
});

describe("dataDir support", () => {
	it("loadConfig reads config.local.json from the given path without copying", async () => {
		const root = await makeTemp("cfg-root-");
		const dataDir = await makeTemp("cfg-data-");
		await writeFile(path.join(root, "config.json"), JSON.stringify({
			servers: { local: { baseUrl: "http://localhost:1234/v1", model: "base-model" } },
			commands: { lint: ["verilator"] },
		}));
		// Missing config.local.json in dataDir: uses config.json alone, creates nothing.
		const alone = await loadConfig(root, path.join(dataDir, "config.local.json"));
		expect(alone.servers.local?.model).toBe("base-model");

		// Present config.local.json in dataDir: overrides shared config.json.
		await writeFile(path.join(dataDir, "config.local.json"), JSON.stringify({
			servers: { local: { model: "override-model" } },
		}));
		const merged = await loadConfig(root, path.join(dataDir, "config.local.json"));
		expect(merged.servers.local?.model).toBe("override-model");
		expect(merged.servers.local?.baseUrl).toBe("http://localhost:1234/v1");
	});

	it("lists agents from both dirs, overrides shipped with dataDir, and writes edits to dataDir", async () => {
		const shipped = await makeTemp("agents-shipped-");
		const writable = await makeTemp("agents-data-");
		await createAgent(shipped, "coder", "Shipped Coder");
		await createAgent(shipped, "reviewer", "Shipped Reviewer");
		await createAgent(writable, "coder", "Custom Coder");

		const dirs = [writable, shipped];
		const list = await listAgentDetails(dirs);
		expect(list.map((a) => ({ id: a.id, name: a.name }))).toEqual([
			{ id: "coder", name: "Custom Coder" },
			{ id: "reviewer", name: "Shipped Reviewer" },
		]);

		// Editing a shipped-only agent writes the override into writable, leaving shipped untouched.
		const detail = await readAgentDetail(dirs, "reviewer");
		await saveAgent(dirs, "reviewer", {
			name: "Edited Reviewer",
			prompt: detail.prompt,
			tools: detail.tools.filter((t) => t.enabled).map((t) => t.name),
			skills: [],
			subagents: [],
			mcp: [],
			maxTurns: detail.maxTurns,
			maxSeconds: detail.maxSeconds,
			smallFileLines: detail.smallFileLines,
			trimContext: detail.trimContext,
		});
		const shippedRaw = JSON.parse(await readFile(path.join(shipped, "reviewer", "agent.json"), "utf8")) as { name: string };
		const writableRaw = JSON.parse(await readFile(path.join(writable, "reviewer", "agent.json"), "utf8")) as { name: string };
		expect(shippedRaw.name).toBe("Shipped Reviewer");
		expect(writableRaw.name).toBe("Edited Reviewer");
	});

	it("engine config() lists agents from both dataDir and root with dataDir overriding", async () => {
		const root = await makeTemp("eng-root-");
		const dataDir = await makeTemp("eng-data-");
		await writeFile(path.join(root, "config.json"), JSON.stringify({ servers: {}, commands: {} }));
		await mkdir(path.join(root, "agents", "coder"), { recursive: true });
		await writeFile(path.join(root, "agents", "coder", "agent.json"), JSON.stringify({ name: "Shipped Coder", tools: ["read_file"] }));
		await mkdir(path.join(root, "agents", "extra"), { recursive: true });
		await writeFile(path.join(root, "agents", "extra", "agent.json"), JSON.stringify({ name: "Extra", tools: ["read_file"] }));
		await mkdir(path.join(dataDir, "agents", "coder"), { recursive: true });
		await writeFile(path.join(dataDir, "agents", "coder", "agent.json"), JSON.stringify({ name: "User Coder", tools: ["read_file"] }));

		const engine = createEngine({ root, dataDir, defaultFolder: root });
		const cfg = await engine.config();
		expect(cfg.agents.map((a) => ({ id: a.id, name: a.name }))).toEqual([
			{ id: "extra", name: "Extra" },
			{ id: "coder", name: "User Coder" },
		]);
	});
});
