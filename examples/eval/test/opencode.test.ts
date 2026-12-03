import { describe, expect, it, vi } from "vitest";
import { runOpenCodeTask, summarizeOpenCodeJsonl } from "../src/opencode.ts";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

describe("OpenCode evaluation adapter", () => {
	it("runs the selected model inside the isolated task workspace", async () => {
		const workspace = await mkdtemp(path.join(os.tmpdir(),"opencode-eval-"));
		const stdout = [
			JSON.stringify({type:"tool_use",part:{type:"tool"}}),
			JSON.stringify({type:"step_finish",part:{type:"step-finish",tokens:{output:17}}}),
		].join("\n");
		const runCommand = vi.fn(async () => ({code:0,stdout,stderr:"",timedOut:false,notFound:false}));
		try {
			const result = await runOpenCodeTask({workspace,prompt:"Repair RTL",model:"ollama/gemma4",seconds:300,runCommand,providerBaseUrl:"http://localhost:11434/v1"});
			expect(result).toMatchObject({ok:true,status:"done",modelCalls:1,toolCalls:1,outputTokens:17});
			expect(runCommand).toHaveBeenCalledWith(expect.stringContaining("--model ollama/gemma4"),expect.objectContaining({cwd:workspace}));
			// The time left is measured after setup, so a millisecond or two may already be spent.
			const timeoutMs = (runCommand.mock.calls[0] as unknown as [string, { timeoutMs: number }])[1].timeoutMs;
			expect(timeoutMs).toBeGreaterThan(299_000);
			expect(timeoutMs).toBeLessThanOrEqual(300_000);
			expect(JSON.parse(await readFile(path.join(workspace,"opencode.json"),"utf8"))).toMatchObject({providers:{ollama:{settings:{baseURL:"http://localhost:11434/v1"}}}});
			expect(await readFile(path.join(workspace,".agentbench-opencode-task.md"),"utf8")).toBe("Repair RTL\n");
		} finally { await rm(workspace,{recursive:true,force:true}); }
	});

	it("summarizes JSONL usage while ignoring non-JSON diagnostics", () => {
		const text = `warning\n${JSON.stringify({type:"step_finish",part:{tokens:{output:9}}})}\n${JSON.stringify({type:"tool_use"})}\nbad {`;
		expect(summarizeOpenCodeJsonl(text)).toEqual({modelCalls:1,toolCalls:1,outputTokens:9});
	});

	it("reports timeout and missing executable without claiming success", async () => {
		const workspace = await mkdtemp(path.join(os.tmpdir(),"opencode-eval-"));
		const timeout = async () => ({code:null,stdout:"",stderr:"",timedOut:true,notFound:false});
		const missing = async () => ({code:null,stdout:"",stderr:"",timedOut:false,notFound:true});
		try {
			expect((await runOpenCodeTask({workspace,prompt:"x",model:"m",seconds:2,runCommand:timeout})).status).toBe("timeout");
			expect((await runOpenCodeTask({workspace,prompt:"x",model:"m",seconds:2,runCommand:missing})).status).toBe("unavailable");
		} finally { await rm(workspace,{recursive:true,force:true}); }
	});

	it("retries a provider no-route error and reports it as unavailable, not a failed attempt", async () => {
		const workspace = await mkdtemp(path.join(os.tmpdir(),"opencode-eval-"));
		const noRoute = {code:1,stdout:JSON.stringify({type:"error",error:{type:"provider.no-route",message:"Model unavailable"}}),stderr:"",timedOut:false,notFound:false};
		const ok = {code:0,stdout:JSON.stringify({type:"step_finish",part:{tokens:{output:3}}}),stderr:"",timedOut:false,notFound:false};
		try {
			const flaky = vi.fn().mockResolvedValueOnce(noRoute).mockResolvedValueOnce(ok);
			expect(await runOpenCodeTask({workspace,prompt:"x",model:"m",seconds:300,runCommand:flaky})).toMatchObject({status:"done",modelCalls:1});
			expect(flaky).toHaveBeenCalledTimes(2);
			const down = vi.fn().mockResolvedValue(noRoute);
			expect((await runOpenCodeTask({workspace,prompt:"x",model:"m",seconds:300,runCommand:down})).status).toBe("unavailable");
			expect(down).toHaveBeenCalledTimes(3);
		} finally { await rm(workspace,{recursive:true,force:true}); }
	});

	it("configures LM Studio provider when lmStudio is enabled", async () => {
		const workspace = await mkdtemp(path.join(os.tmpdir(),"opencode-eval-"));
		const runCommand = vi.fn(async () => ({code:0,stdout:"",stderr:"",timedOut:false,notFound:false}));
		try {
			const res = await runOpenCodeTask({workspace,prompt:"Fix RTL",model:"lmstudio/qwen3-coder",seconds:120,providerBaseUrl:"http://127.0.0.1:1234/v1",lmStudio:true,runCommand});
			expect(res.ok).toBe(true);
			expect(JSON.parse(await readFile(path.join(workspace,"opencode.json"),"utf8"))).toEqual({
				$schema:"https://opencode.ai/config.json",
				providers:{lmstudio:{settings:{baseURL:"http://127.0.0.1:1234/v1"}}},
			});
		} finally { await rm(workspace,{recursive:true,force:true}); }
	});

	it("writes Ross MCP servers and copies skill folders into .opencode/skills", async () => {
		const temp = await mkdtemp(path.join(os.tmpdir(),"opencode-ross-"));
		const workspace = path.join(temp,"work");
		const skillDir = path.join(temp,"guides","vivado-rtl-lint");
		await mkdir(workspace,{recursive:true});
		await mkdir(path.join(skillDir,"refs"),{recursive:true});
		await writeFile(path.join(skillDir,"SKILL.md"),"---\nname: vivado-rtl-lint\ndescription: Lint RTL\n---\nCheck lint.\n");
		await writeFile(path.join(skillDir,"refs","rules.txt"),"rule-1\n");
		const runCommand = vi.fn(async () => ({code:0,stdout:"",stderr:"",timedOut:false,notFound:false}));
		try {
			const result = await runOpenCodeTask({
				workspace,
				prompt:"Lint RTL",
				model:"lmstudio/qwen3-coder",
				seconds:120,
				providerBaseUrl:"http://127.0.0.1:1234/v1",
				lmStudio:true,
				ross:{
					mcp:[
						{name:"ross_vivado",command:"node",args:["vivado-mcp.mjs","--stdio-bridge"],env:{VIVADO_MODE:"batch"},tools:["vivado_execute","vivado_status","vivado_log_messages"],enabled:true},
						{name:"ross_docs",command:"",args:[],url:"http://127.0.0.1:8080/mcp/doc-search",env:{Authorization:"Bearer secret"},enabled:true},
					],
					skills:[{name:"vivado-rtl-lint",dir:skillDir}],
				},
				runCommand,
			});
			expect(result.ok).toBe(true);
			expect(JSON.parse(await readFile(path.join(workspace,"opencode.json"),"utf8"))).toEqual({
				$schema:"https://opencode.ai/config.json",
				providers:{lmstudio:{settings:{baseURL:"http://127.0.0.1:1234/v1"}}},
				mcp:{
					servers:{
						ross_vivado:{type:"local",command:["node","vivado-mcp.mjs","--stdio-bridge"],environment:{VIVADO_MODE:"batch"}},
						ross_docs:{type:"remote",url:"http://127.0.0.1:8080/mcp/doc-search",headers:{Authorization:"Bearer secret"}},
					},
				},
			});
			expect(await readFile(path.join(workspace,".opencode/skills/vivado-rtl-lint/SKILL.md"),"utf8")).toContain("Check lint.");
			expect(await readFile(path.join(workspace,".opencode/skills/vivado-rtl-lint/refs/rules.txt"),"utf8")).toBe("rule-1\n");
		} finally { await rm(temp,{recursive:true,force:true}); }
	});
});
