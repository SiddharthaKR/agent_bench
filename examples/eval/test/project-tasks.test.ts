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

it("rejects --ross outside opencode, --workflow outside harness, and invalid --agent ids", () => {
	const expectedRossMsg = "--ross is for --mode opencode. To test Ross in Agent Bench, give your workflow an agent with Ross attached (Agents screen) and pass --workflow.";
	const raw = spawnSync(process.execPath, ["examples/eval/scripts/project_tasks.ts", "--server", "local", "--mode", "raw", "--ross"], { encoding: "utf8" });
	expect(raw.status).not.toBe(0);
	expect(raw.stderr).toContain(expectedRossMsg);

	const harnessRoss = spawnSync(process.execPath, ["examples/eval/scripts/project_tasks.ts", "--server", "local", "--mode", "harness", "--ross"], { encoding: "utf8" });
	expect(harnessRoss.status).not.toBe(0);
	expect(harnessRoss.stderr).toContain(expectedRossMsg);

	const wfRaw = spawnSync(process.execPath, ["examples/eval/scripts/project_tasks.ts", "--server", "local", "--mode", "raw", "--workflow", "cheap-first"], { encoding: "utf8" });
	expect(wfRaw.status).not.toBe(0);
	expect(wfRaw.stderr).toContain("--workflow works only with --mode harness.");

	const badAgent = spawnSync(process.execPath, ["examples/eval/scripts/project_tasks.ts", "--server", "local", "--mode", "harness", "--agent", "../bad"], { encoding: "utf8" });
	expect(badAgent.status).not.toBe(0);
	expect(badAgent.stderr).toContain("Invalid --agent id");
}, 30_000); // three child Node processes; slower than 5 s under a full test run

it("resolves workflows by id or .json path and validates workflows and agent folders", async () => {
	const { loadWorkflowChoice, resolveAgentDir } = await import("../src/workflow-lookup.ts");
	const root = await mkdtemp(path.join(tmpdir(), "wf-lookup-"));
	try {
		const dataDir = path.join(root, "data");
		await mkdir(path.join(dataDir, "workflows"), { recursive: true });
		await mkdir(path.join(root, "workflows"), { recursive: true });
		await mkdir(path.join(root, "examples", "eval", "workflows"), { recursive: true });
		await mkdir(path.join(dataDir, "agents", "fpga-ross"), { recursive: true });
		await mkdir(path.join(root, "agents", "fpga"), { recursive: true });
		await mkdir(path.join(root, "agents", "testbench"), { recursive: true });
		await writeFile(path.join(dataDir, "agents", "fpga-ross", "agent.json"), JSON.stringify({ name: "fpga-ross", tools: ["read_file"] }));
		await writeFile(path.join(root, "agents", "fpga", "agent.json"), JSON.stringify({ name: "fpga", tools: ["read_file"] }));
		await writeFile(path.join(root, "agents", "testbench", "agent.json"), JSON.stringify({ name: "testbench", tools: ["read_file"] }));

		const dataFlow = { id: "my-flow", name: "Data Flow", task: "x", steps: [{ id: "s1", type: "agent", agent: "fpga-ross", name: "Run", task: "{task}" }] };
		const rootFlow = { id: "my-flow", name: "Root Flow", task: "x", steps: [{ id: "s1", type: "agent", agent: "fpga", name: "Run", task: "{task}" }] };
		const evalFlow = { id: "eval-only", name: "Eval Only", task: "x", steps: [{ id: "s1", type: "agent", agent: "fpga", name: "Run", task: "{task}" }] };
		await writeFile(path.join(dataDir, "workflows", "my-flow.json"), JSON.stringify(dataFlow));
		await writeFile(path.join(root, "workflows", "my-flow.json"), JSON.stringify(rootFlow));
		await writeFile(path.join(root, "examples", "eval", "workflows", "eval-only.json"), JSON.stringify(evalFlow));

		const customPath = path.join(root, "custom-flow.json");
		await writeFile(customPath, JSON.stringify({ id: "from-path", name: "From Path", task: "x", steps: [{ id: "s1", type: "agent", agent: "fpga-ross", name: "Run", task: "{task}" }] }));

		expect((await loadWorkflowChoice("my-flow", { root, dataDir })).name).toBe("Data Flow");
		expect((await loadWorkflowChoice("my-flow", { root })).name).toBe("Root Flow");
		expect((await loadWorkflowChoice("eval-only", { root, dataDir })).name).toBe("Eval Only");
		expect((await loadWorkflowChoice("debug-reproduce-fix", { root, dataDir })).id).toBe("debug-reproduce-fix");
		expect((await loadWorkflowChoice(customPath, { root, dataDir })).id).toBe("from-path");
		expect(await resolveAgentDir("fpga-ross", root, dataDir)).toBe(path.join(dataDir, "agents", "fpga-ross"));

		await expect(loadWorkflowChoice("no-such-workflow", { root, dataDir })).rejects.toThrow(/Unknown workflow "no-such-workflow"/);

		const badFlowPath = path.join(root, "invalid.json");
		await writeFile(badFlowPath, JSON.stringify({ id: "bad", name: "Bad", task: "x", steps: [] }));
		await expect(loadWorkflowChoice(badFlowPath, { root, dataDir })).rejects.toThrow(/Invalid workflow.*no steps/);

		const missingAgentPath = path.join(root, "missing-agent.json");
		await writeFile(missingAgentPath, JSON.stringify({ id: "miss", name: "Miss", task: "x", steps: [{ id: "s1", type: "agent", agent: "ghost", name: "Run", task: "{task}" }] }));
		await expect(loadWorkflowChoice(missingAgentPath, { root, dataDir })).rejects.toThrow(/missing agent "ghost"/);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
