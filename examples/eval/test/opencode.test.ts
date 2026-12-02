import { describe, expect, it, vi } from "vitest";
import { runOpenCodeTask } from "../src/opencode.ts";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

describe("OpenCode evaluation adapter", () => {
	it("runs the selected model inside the isolated task workspace", async () => {
		const workspace = await mkdtemp(path.join(os.tmpdir(),"opencode-eval-"));
		const runCommand = vi.fn(async () => ({code:0,stdout:"edited",stderr:"",timedOut:false,notFound:false}));
		try {
			const result = await runOpenCodeTask({workspace,prompt:"Repair RTL",model:"ollama/gemma4",seconds:300,runCommand,providerBaseUrl:"http://localhost:11434/v1"});
			expect(result).toMatchObject({ok:true,status:"done"});
			expect(runCommand).toHaveBeenCalledWith(expect.stringContaining("--model ollama/gemma4"),expect.objectContaining({cwd:workspace,timeoutMs:300000}));
			expect(JSON.parse(await readFile(path.join(workspace,"opencode.json"),"utf8"))).toMatchObject({providers:{ollama:{settings:{baseURL:"http://localhost:11434/v1"}}}});
			expect(await readFile(path.join(workspace,".agentbench-opencode-task.md"),"utf8")).toBe("Repair RTL\n");
		} finally { await rm(workspace,{recursive:true,force:true}); }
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
});
