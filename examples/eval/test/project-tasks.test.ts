import { it, expect } from "vitest";
import { chmod, mkdtemp, mkdir, writeFile, readdir, readFile, access, rm } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { tmpdir } from "node:os";

async function fixture(kind = "script") {
	const root = await mkdtemp(path.join(tmpdir(), "project-task-"));
	const taskDir = path.join(root, "task");
	const source = path.join(root,"source");
	await mkdir(path.join(taskDir,"check"),{recursive:true});
	await mkdir(source);
	await writeFile(path.join(source,"a.v"),"start");
	await writeFile(path.join(source,"extra"),"private");
	await writeFile(path.join(taskDir,"task.md"),"Edit a.v");
	await writeFile(path.join(taskDir,"task.json"),JSON.stringify({project:"pyrpl",files:["a.v"],seconds:30,check:{kind,file:"test.mjs"}}));
	await writeFile(path.join(taskDir,"check/test.mjs"),'console.log("PASS")');
	return { taskDir, source, folder:path.join(root,"run") };
}
it("rejects escaping paths and invalid budgets or checks",async () => {
	const {validateTask} = await import("../src/project-tasks.ts");
	const base = {project:"pyrpl",files:["a.v"],seconds:30,check:{kind:"script",file:"test.mjs"}};
	expect(validateTask(base)).toEqual(base);
	for (const overrides of [{files:["../a"]},{files:["C:/a"]},{seconds:0},{check:{kind:"unknown"}},{check:{kind:"script",file:"../script"}}]) expect(() => validateTask({...base,...overrides})).toThrow();
});
it("accepts held-out SystemVerilog debug tasks",async () => {
	const {validateTask} = await import("../src/project-tasks.ts");
	const task = {project:"rtl-debug",split:"heldout",files:["rtl/top.sv"],seconds:30,check:{kind:"icarus",file:"tb.sv"}};
	expect(validateTask(task)).toEqual(task);
});
it("copies only listed files and keeps the check private until the agent finishes",async () => {
	const {runProjectTask} = await import("../src/project-tasks.ts");
	const base = await fixture();
	const options = {...base,folder:path.join(base.folder,"pyrpl","task")};
	let files: string[] = [];
	const result = await runProjectTask(options,async (workspace) => {
		files = await readdir(workspace);
		await expect(access(path.join(options.folder,"check"))).rejects.toThrow();
	});
	expect(files).toEqual(["a.v"]);
	expect(result.verdict).toBe("PASS");
	expect(await readFile(path.join(options.folder,"check/test.mjs"),"utf8")).toContain("PASS");
});
it("skips Vivado before invoking the agent when unavailable",async () => {
	const {runProjectTask} = await import("../src/project-tasks.ts");
	const result = await runProjectTask({...await fixture("vivado"),hasVivado:()=>false},async () => {throw Error("unexpected agent");});
	expect(result.verdict).toBe("skipped: needs Vivado");
});
it("clears read-only permissions on copied workspace files",async () => {
	const {runProjectTask} = await import("../src/project-tasks.ts");
	const base = await fixture();
	await chmod(path.join(base.source,"a.v"),0o444);
	const result = await runProjectTask(base,async (workspace) => {
		await writeFile(path.join(workspace,"a.v"),"updated");
	});
	expect(result.verdict).toBe("PASS");
	expect(await readFile(path.join(base.folder,"work/a.v"),"utf8")).toBe("updated");
});

it("loads a complete Ross setup and reports every missing piece in one error", async () => {
	const { loadRossSetup, DEFAULT_ROSS_SKILLS, DEFAULT_ROSS_VIVADO_TOOLS } = await import("../src/ross-setup.ts");
	const root = await mkdtemp(path.join(tmpdir(), "ross-setup-"));
	try {
		const skillsDir = path.join(root, "ross-skills");
		for (const name of DEFAULT_ROSS_SKILLS) {
			await mkdir(path.join(skillsDir, name), { recursive: true });
			await writeFile(path.join(skillsDir, name, "SKILL.md"), `---\nname: ${name}\ndescription: Guide ${name}\n---\nBody for ${name}\n`);
		}
		const localPath = path.join(root, "config.local.json");
		await writeFile(localPath, JSON.stringify({
			mcpServers: [
				{ name: "ross_vivado", command: "node", args: ["bridge.mjs", "--stdio-bridge"], env: { XILINX_VIVADO: "/opt/vivado" } },
				{ name: "ross_docs", command: "", args: [], url: "http://127.0.0.1:8080/mcp/doc-search", env: { Authorization: "Bearer tok" } },
			],
			ross: { skillsDir },
		}));

		const setup = await loadRossSetup(localPath, root);
		expect(setup.mcp).toEqual([
			{ name: "ross_vivado", command: "node", args: ["bridge.mjs", "--stdio-bridge"], env: { XILINX_VIVADO: "/opt/vivado" }, tools: [...DEFAULT_ROSS_VIVADO_TOOLS], enabled: true },
			{ name: "ross_docs", command: "", args: [], url: "http://127.0.0.1:8080/mcp/doc-search", env: { Authorization: "Bearer tok" }, enabled: true },
		]);
		expect(setup.skills.map((s) => s.name)).toEqual([...DEFAULT_ROSS_SKILLS]);

		await writeFile(localPath, JSON.stringify({ mcpServers: [], ross: {} }));
		await expect(loadRossSetup(localPath, root)).rejects.toThrow(/AMD Ross setup is incomplete:.*ross_vivado.*ross_docs.*ross\.skillsDir/s);

		await rm(path.join(skillsDir, "vivado-rtl-lint", "SKILL.md"));
		await writeFile(localPath, JSON.stringify({
			mcpServers: [{ name: "ross_vivado", command: "node", args: ["bridge.mjs"] }],
			ross: { skillsDir, skills: ["vivado-rtl-lint", "hls-run-flow"] },
		}));
		await expect(loadRossSetup(localPath, root)).rejects.toThrow(/AMD Ross setup is incomplete:.*ross_docs not in the MCP library.*skill vivado-rtl-lint has no SKILL\.md/s);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

it("prepares a run-local Ross agent copy without modifying the source agent", async () => {
	const { prepareRossAgent } = await import("../src/ross-setup.ts");
	const { loadAgent } = await import("../../../src/agent.ts");
	const root = await mkdtemp(path.join(tmpdir(), "ross-agent-"));
	try {
		const sourceDir = path.join(root, "agents", "fpga");
		const testbenchDir = path.join(root, "agents", "testbench");
		const targetDir = path.join(root, "runs", "run-1", "agents", "fpga-ross");
		const guideDir = path.join(root, "guides", "vivado-rtl-lint");
		await mkdir(path.join(sourceDir, "skills"), { recursive: true });
		await mkdir(testbenchDir, { recursive: true });
		await mkdir(guideDir, { recursive: true });

		const origAgentJson = JSON.stringify({ name: "FPGA agent", tools: ["read_file", "use_skill"], skills: ["verilog-rules"], subagents: ["testbench"] }, null, "\t") + "\n";
		const origPrompt = "Original prompt.\n";
		const origSkill = "---\nname: verilog-rules\ndescription: Verilog rules\nalways: true\n---\nKeep clean.\n";
		await writeFile(path.join(sourceDir, "agent.json"), origAgentJson);
		await writeFile(path.join(sourceDir, "prompt.md"), origPrompt);
		await writeFile(path.join(sourceDir, "skills", "verilog-rules.md"), origSkill);
		await writeFile(path.join(testbenchDir, "agent.json"), JSON.stringify({ name: "Testbench", tools: ["read_file"] }));
		await writeFile(path.join(testbenchDir, "prompt.md"), "TB prompt.\n");
		await writeFile(path.join(guideDir, "SKILL.md"), "---\nname: vivado-rtl-lint\ndescription: Lint RTL with Vivado\n---\nRun lint first.\n");

		await prepareRossAgent(sourceDir, targetDir, {
			mcp: [
				{ name: "ross_vivado", command: "node", args: ["bridge.mjs"], env: { A: "1" }, tools: ["vivado_execute", "vivado_status", "vivado_log_messages"], enabled: true },
				{ name: "ross_docs", command: "", args: [], url: "http://127.0.0.1:8080/mcp/doc-search", enabled: true },
			],
			skills: [{ name: "vivado-rtl-lint", dir: guideDir }],
		});

		expect(await readFile(path.join(sourceDir, "agent.json"), "utf8")).toBe(origAgentJson);
		expect(await readFile(path.join(sourceDir, "prompt.md"), "utf8")).toBe(origPrompt);
		expect(await readFile(path.join(sourceDir, "skills", "verilog-rules.md"), "utf8")).toBe(origSkill);
		expect(await readdir(path.join(sourceDir, "skills"))).toEqual(["verilog-rules.md"]);

		const copiedAgent = JSON.parse(await readFile(path.join(targetDir, "agent.json"), "utf8"));
		expect(copiedAgent.skills).toEqual(["verilog-rules", "vivado-rtl-lint"]);
		expect(copiedAgent.ipPins).toBe(true);
		expect(copiedAgent.mcp).toEqual([
			{ name: "ross_vivado", command: "node", args: ["bridge.mjs"], env: { A: "1" }, tools: ["vivado_execute", "vivado_status", "vivado_log_messages"], enabled: true },
			{ name: "ross_docs", command: "", args: [], url: "http://127.0.0.1:8080/mcp/doc-search", enabled: true },
		]);
		expect(await readFile(path.join(targetDir, "skills", "vivado-rtl-lint.md"), "utf8")).toContain("Run lint first.");

		const loaded = await loadAgent(targetDir);
		expect(loaded.systemPrompt).toContain("vivado-rtl-lint: Lint RTL with Vivado");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

it("rejects --ross with raw or cheap mode and invalid --agent ids", () => {
	const raw = spawnSync(process.execPath, ["examples/eval/scripts/project_tasks.ts", "--server", "local", "--mode", "raw", "--ross"], { encoding: "utf8" });
	expect(raw.status).not.toBe(0);
	expect(raw.stderr).toContain("--ross works with --mode harness or --mode opencode.");

	const badAgent = spawnSync(process.execPath, ["examples/eval/scripts/project_tasks.ts", "--server", "local", "--mode", "harness", "--agent", "../bad"], { encoding: "utf8" });
	expect(badAgent.status).not.toBe(0);
	expect(badAgent.stderr).toContain("Invalid --agent id");
});
