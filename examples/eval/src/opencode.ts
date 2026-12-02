import type { Exec } from "../../../src/types.ts";

export interface OpenCodeRun {
	ok: boolean;
	status: "done" | "failed" | "timeout" | "unavailable";
	text: string;
}

/** Run OpenCode in the same isolated workspace and budget used by other eval modes. */
export async function runOpenCodeTask(options: { workspace: string; prompt: string; model: string; seconds: number; exec: Exec; signal?: AbortSignal }): Promise<OpenCodeRun> {
	const program = process.platform === "win32" ? "opencode.cmd" : "opencode";
	const output = await options.exec(program,["run","--standalone","--auto","--model",options.model,"--format","json",options.prompt],{
		cwd:options.workspace,timeoutMs:options.seconds*1000,signal:options.signal,
	});
	const text = [output.stdout,output.stderr].filter(Boolean).join("\n").trim();
	if (output.notFound) return {ok:false,status:"unavailable",text:"OpenCode is not installed or is not on PATH."};
	if (output.timedOut) return {ok:false,status:"timeout",text:`OpenCode timed out after ${options.seconds} s.\n${text}`.trim()};
	if (output.code !== 0) return {ok:false,status:"failed",text:text || `OpenCode exited with code ${output.code}.`};
	return {ok:true,status:"done",text:text || "OpenCode finished with no output."};
}
