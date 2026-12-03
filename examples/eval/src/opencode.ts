import { cp, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { runShellCommand } from "../../../src/tools/exec.ts";
import type { RossSetup } from "./ross-setup.ts";

export interface OpenCodeRun {
	ok: boolean;
	status: "done" | "failed" | "timeout" | "unavailable";
	text: string;
	modelCalls: number;
	toolCalls: number;
	outputTokens: number;
}

export function summarizeOpenCodeJsonl(text: string): Pick<OpenCodeRun,"modelCalls"|"toolCalls"|"outputTokens"> {
	let modelCalls = 0;
	let toolCalls = 0;
	let outputTokens = 0;
	for (const line of text.split(/\r?\n/)) {
		if (!line.trim().startsWith("{")) continue;
		try {
			const event = JSON.parse(line) as {type?:string;part?:{type?:string;tokens?:{output?:number}}};
			if (event.type === "step_finish") {
				modelCalls++;
				outputTokens += Number(event.part?.tokens?.output ?? 0);
			}
			if (event.type === "tool_use") toolCalls++;
		} catch { /* retain raw output; malformed lines simply do not contribute metrics */ }
	}
	return {modelCalls,toolCalls,outputTokens};
}

/** Run OpenCode in the same isolated workspace and budget used by other eval modes. */
export async function runOpenCodeTask(options: { workspace: string; prompt: string; model: string; seconds: number; providerBaseUrl?: string; lmStudio?: boolean; ross?: RossSetup; signal?: AbortSignal; runCommand?: typeof runShellCommand }): Promise<OpenCodeRun> {
	if (!/^[\w./:+-]+$/.test(options.model)) return {ok:false,status:"failed",text:"Invalid OpenCode model id.",modelCalls:0,toolCalls:0,outputTokens:0};
	const providers: Record<string, unknown> = {};
	if (options.providerBaseUrl && options.model.startsWith("ollama/")) {
		providers.ollama = {settings:{baseURL:options.providerBaseUrl}};
	} else if (options.providerBaseUrl && options.lmStudio && options.model.startsWith("lmstudio/")) {
		providers.lmstudio = {settings:{baseURL:options.providerBaseUrl}};
	}
	let mcpServers: Record<string, unknown> | undefined;
	if (options.ross) {
		mcpServers = {};
		for (const server of options.ross.mcp) {
			if (!server.enabled) continue;
			const hasEnv = server.env && Object.keys(server.env).length > 0;
			if (server.url) {
				mcpServers[server.name] = {
					type:"remote",
					url:server.url,
					...(hasEnv ? {headers:server.env} : {}),
				};
			} else {
				mcpServers[server.name] = {
					type:"local",
					command:[server.command,...server.args],
					...(hasEnv ? {environment:server.env} : {}),
				};
			}
		}
		for (const skill of options.ross.skills) {
			const targetDir = path.join(options.workspace,".opencode","skills",skill.name);
			await mkdir(path.dirname(targetDir),{recursive:true});
			await cp(skill.dir,targetDir,{recursive:true});
		}
	}
	if (Object.keys(providers).length > 0 || mcpServers) {
		await writeFile(path.join(options.workspace,"opencode.json"),JSON.stringify({
			$schema:"https://opencode.ai/config.json",
			...(Object.keys(providers).length > 0 ? {providers} : {}),
			...(mcpServers ? {mcp:{servers:mcpServers}} : {}),
		},null,"\t")+"\n");
	}
	const taskFile = ".agentbench-opencode-task.md";
	await writeFile(path.join(options.workspace,taskFile),options.prompt+"\n");
	const executable = process.platform === "win32" ? "opencode.cmd" : "opencode";
	const command = `${executable} run --standalone --auto --model ${options.model} --format json --file ${taskFile} Implement the attached task. Edit the project files and verify the result.`;
	const started = Date.now();
	let output: Awaited<ReturnType<typeof runShellCommand>>;
	let text = "";
	let usage = summarizeOpenCodeJsonl("");
	// OpenCode sometimes reports the local provider route as unavailable before any model call; retry that, never a real attempt.
	for (let attempt = 0; ; attempt++) {
		const left = options.seconds*1000 - (Date.now()-started);
		output = await (options.runCommand ?? runShellCommand)(command,{cwd:options.workspace,timeoutMs:Math.max(1000,left),signal:options.signal});
		text = [output.stdout,output.stderr].filter(Boolean).join("\n").trim();
		usage = summarizeOpenCodeJsonl(text);
		const noRoute = usage.modelCalls === 0 && /"type":"error"[^\n]*provider\.no-route/.test(text);
		if (!noRoute) break;
		if (attempt >= 2 || left < 30_000) return {ok:false,status:"unavailable",text:`OpenCode could not reach the model provider.\n${text}`,...usage};
		await new Promise(resolve => setTimeout(resolve,options.runCommand ? 0 : 5000));
	}
	if (output.notFound) return {ok:false,status:"unavailable",text:"OpenCode is not installed or is not on PATH.",...usage};
	if (output.timedOut) return {ok:false,status:"timeout",text:`OpenCode timed out after ${options.seconds} s.\n${text}`.trim(),...usage};
	if (output.code !== 0) return {ok:false,status:"failed",text:text || `OpenCode exited with code ${output.code}.`,...usage};
	return {ok:true,status:"done",text:text || "OpenCode finished with no output.",...usage};
}
