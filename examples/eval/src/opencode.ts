import type { Exec } from "../../../src/types.ts";
import { writeFile } from "node:fs/promises";
import path from "node:path";

export interface OpenCodeRun {
	ok: boolean;
	status: "done" | "failed" | "timeout" | "unavailable";
	text: string;
}

/** Run OpenCode in the same isolated workspace and budget used by other eval modes. */
export async function runOpenCodeTask(options: { workspace: string; prompt: string; model: string; seconds: number; exec: Exec; providerBaseUrl?: string; signal?: AbortSignal }): Promise<OpenCodeRun> {
	if (options.providerBaseUrl && options.model.startsWith("ollama/")) {
		await writeFile(path.join(options.workspace,"opencode.json"),JSON.stringify({
			$schema:"https://opencode.ai/config.json",
			providers:{ollama:{settings:{baseURL:options.providerBaseUrl}}},
		},null,"\t")+"\n");
	}
	const openCodeArgs = ["run","--standalone","--auto","--model",options.model,"--format","json",options.prompt];
	const program = process.platform === "win32" ? "cmd.exe" : "opencode";
	const args = process.platform === "win32" ? ["/d","/s","/c","opencode.cmd",...openCodeArgs] : openCodeArgs;
	const output = await options.exec(program,args,{
		cwd:options.workspace,timeoutMs:options.seconds*1000,signal:options.signal,
	});
	const text = [output.stdout,output.stderr].filter(Boolean).join("\n").trim();
	if (output.notFound) return {ok:false,status:"unavailable",text:"OpenCode is not installed or is not on PATH."};
	if (output.timedOut) return {ok:false,status:"timeout",text:`OpenCode timed out after ${options.seconds} s.\n${text}`.trim()};
	if (output.code !== 0) return {ok:false,status:"failed",text:text || `OpenCode exited with code ${output.code}.`};
	return {ok:true,status:"done",text:text || "OpenCode finished with no output."};
}
