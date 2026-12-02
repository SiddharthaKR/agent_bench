import { describe, expect, it, vi } from "vitest";
import { runOpenCodeTask } from "../src/opencode.ts";
import type { Exec } from "../../../src/types.ts";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

describe("OpenCode evaluation adapter", () => {
	it("runs the selected model inside the isolated task workspace", async () => {
		const workspace = await mkdtemp(path.join(os.tmpdir(),"opencode-eval-"));
		const exec: Exec = vi.fn(async () => ({code:0,stdout:"edited",stderr:"",timedOut:false,notFound:false}));
		try {
			const result = await runOpenCodeTask({workspace,prompt:"Repair RTL",model:"ollama/gemma4",seconds:300,exec,providerBaseUrl:"http://localhost:11434/v1"});
			expect(result).toMatchObject({ok:true,status:"done"});
			const openCodeArgs = ["run","--standalone","--auto","--model","ollama/gemma4","--format","json","Repair RTL"];
			expect(exec).toHaveBeenCalledWith(process.platform === "win32" ? "cmd.exe" : "opencode",process.platform === "win32" ? ["/d","/s","/c","opencode.cmd",...openCodeArgs] : openCodeArgs,expect.objectContaining({cwd:workspace,timeoutMs:300000}));
			expect(JSON.parse(await readFile(path.join(workspace,"opencode.json"),"utf8"))).toMatchObject({providers:{ollama:{settings:{baseURL:"http://localhost:11434/v1"}}}});
		} finally { await rm(workspace,{recursive:true,force:true}); }
	});

	it("reports timeout and missing executable without claiming success", async () => {
		const timeout: Exec = async () => ({code:null,stdout:"",stderr:"",timedOut:true,notFound:false});
		const missing: Exec = async () => ({code:null,stdout:"",stderr:"",timedOut:false,notFound:true});
		expect((await runOpenCodeTask({workspace:"C:/w",prompt:"x",model:"m",seconds:2,exec:timeout})).status).toBe("timeout");
		expect((await runOpenCodeTask({workspace:"C:/w",prompt:"x",model:"m",seconds:2,exec:missing})).status).toBe("unavailable");
	});
});
