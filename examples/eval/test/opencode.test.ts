import { describe, expect, it, vi } from "vitest";
import { runOpenCodeTask, summarizeOpenCodeJsonl } from "../src/opencode.ts";
import { mkdtemp, readFile, rm } from "node:fs/promises";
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
			expect(runCommand).toHaveBeenCalledWith(expect.stringContaining("--model ollama/gemma4"),expect.objectContaining({cwd:workspace,timeoutMs:300000}));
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
});
