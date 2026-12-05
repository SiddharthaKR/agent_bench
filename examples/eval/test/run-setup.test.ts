import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Workflow } from "../../../src/shared/api.ts";
import { describeRunSetup } from "../src/run-setup.ts";

const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });

async function agentFolder(): Promise<string> {
	const root = await mkdtemp(path.join(os.tmpdir(), "run-setup-"));
	dirs.push(root);
	const dir = path.join(root, "rtl");
	await mkdir(path.join(dir, "skills"), { recursive: true });
	await writeFile(path.join(dir, "agent.json"), JSON.stringify({
		name: "RTL agent", tools: ["read_file", "write_file", "compile"], subagents: ["verifier"],
		skills: ["rules", "fsm", "fixed"],
		mcp: [{ use: "ross_docs", enabled: true }, { use: "ross_vivado", enabled: true }, { use: "not_in_library", enabled: true }],
	}));
	const skill = (name: string, always = false) => `---\nname: ${name}\ndescription: ${name} help\nalways: ${always}\n---\nText.\n`;
	await writeFile(path.join(dir, "skills", "rules.md"), skill("rules", true));
	await writeFile(path.join(dir, "skills", "fsm.md"), skill("fsm"));
	await writeFile(path.join(dir, "skills", "fixed.md"), skill("fixed"));
	await writeFile(path.join(dir, "skills", "unused.md"), skill("unused"));
	return dir;
}

const library = [
	{ name: "ross_docs", command: "node", args: ["docs.js"], env: { TOKEN: "secret" } },
	{ name: "ross_vivado", command: "node", args: ["vivado.js"] },
];

describe("run setup", () => {
	it("records each step's agent, skills, MCP servers, tools and helpers as they were at the start", async () => {
		const dir = await agentFolder();
		const workflow: Workflow = { id: "compare", name: "Compare", task: "t", vars: {}, steps: [
			{ id: "agent", type: "agent", name: "Harness agent", agent: "rtl", task: "{task}", skills: ["fixed"], excludedSkills: ["fsm"], excludedMcpServers: ["ross_vivado"], onFail: { goTo: "agent", maxRounds: 2 } },
			{ id: "raw", type: "raw", name: "Raw model answer" },
			{ id: "judge", type: "judge", name: "Harness" },
		] } as Workflow;
		const setup = await describeRunSetup({ workflow, serverId: "office", server: { baseUrl: "http://x", model: "m", temperature: 0.2, extra: { max_tokens: 4096 } }, repeats: 1, seconds: 300, agentDirOf: async () => dir, globalSkillDirs: [], mcpLibrary: library, now: new Date("2026-12-05T00:00:00Z") });

		expect(setup.server).toEqual({ id: "office", model: "m", temperature: 0.2, maxTokens: 4096 });
		expect(setup.secondsPerProblem).toBe(300);
		expect(setup.steps[0]).toMatchObject({
			agent: { id: "rtl", name: "RTL agent" },
			skills: ["fixed", "rules"],
			preloaded: ["fixed", "rules"],
			mcp: ["ross_docs"],
			tools: ["read_file", "write_file", "compile"],
			helpers: ["verifier"],
			onFail: { back: "agent", maxRounds: 2 },
		});
		expect(setup.steps[0]!.mcpProblems?.join(" ")).toContain("not_in_library");
		expect(setup.steps.slice(1).map((step) => step.type)).toEqual(["raw", "judge"]);
		expect(JSON.stringify(setup)).not.toContain("secret");
	});

	it("uses the step's own tool list when it sets one, and still records an agent that cannot be read", async () => {
		const dir = await agentFolder();
		const workflow: Workflow = { id: "w", name: "W", task: "t", vars: {}, steps: [
			{ id: "a", type: "agent", name: "A", agent: "rtl", task: "t", tools: ["compile"] },
			{ id: "b", type: "agent", name: "B", agent: "gone", task: "t" },
		] } as Workflow;
		const setup = await describeRunSetup({ workflow, serverId: "s", server: { baseUrl: "http://x", model: "m" }, repeats: 2, agentDirOf: async (id) => id === "rtl" ? dir : path.join(dir, "..", "gone"), globalSkillDirs: [], mcpLibrary: library });
		expect(setup.steps[0]!.tools).toEqual(["compile"]);
		expect(setup.steps[1]).toEqual({ step: "b", name: "B", type: "agent", agent: { id: "gone", name: "gone" } });
	});
});
