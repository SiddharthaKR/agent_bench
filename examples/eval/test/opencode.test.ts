import { describe, expect, it, vi } from "vitest";
import { runOpenCodeTask } from "../src/opencode.ts";
import type { Exec } from "../../../src/types.ts";

describe("OpenCode evaluation adapter", () => {
	it("runs the selected model inside the isolated task workspace", async () => {
		const exec: Exec = vi.fn(async () => ({code:0,stdout:"edited",stderr:"",timedOut:false,notFound:false}));
		const result = await runOpenCodeTask({workspace:"C:/task/work",prompt:"Repair RTL",model:"ollama/gemma4",seconds:300,exec});
		expect(result).toMatchObject({ok:true,status:"done"});
		expect(exec).toHaveBeenCalledWith(process.platform === "win32" ? "opencode.cmd" : "opencode",[
			"run","--standalone","--auto","--model","ollama/gemma4","--format","json","Repair RTL",
		],expect.objectContaining({cwd:"C:/task/work",timeoutMs:300000}));
	});

	it("reports timeout and missing executable without claiming success", async () => {
		const timeout: Exec = async () => ({code:null,stdout:"",stderr:"",timedOut:true,notFound:false});
		const missing: Exec = async () => ({code:null,stdout:"",stderr:"",timedOut:false,notFound:true});
		expect((await runOpenCodeTask({workspace:"C:/w",prompt:"x",model:"m",seconds:2,exec:timeout})).status).toBe("timeout");
		expect((await runOpenCodeTask({workspace:"C:/w",prompt:"x",model:"m",seconds:2,exec:missing})).status).toBe("unavailable");
	});
});
