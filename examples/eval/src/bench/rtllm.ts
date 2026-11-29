import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { runAgent } from "../../../../src/agent.ts";
import { readReply, replyTokenLimit, type ServerConfig } from "../../../../src/model.ts";
import type { CommandConfig } from "../../../../src/types.ts";

export interface RtllmTask {
	name: string;
	category: string;
	dir: string;
	specFile: string;
	testbenchFile: string;
	referenceFile?: string;
}

export type RtllmVerdict = "PASS" | "MISMATCH" | "COMPILE_ERROR" | "NO_FILE" | "TIME" | "JUDGE_ERROR";

export interface RtllmResultRow {
	when: string;
	run: string;
	suite: "rtllm";
	task: string;
	server: string;
	model: string;
	mode: "raw" | "harness";
	verdict: RtllmVerdict;
	pass: boolean;
	seconds: number;
	modelCalls: number;
	tokens: number;
}

export function discoverRtllmTasks(rtllmRoot: string, maxEntries = 20_000): RtllmTask[] {
	if (!fs.existsSync(rtllmRoot)) {
		throw new Error(`RTLLM root not found: ${rtllmRoot}`);
	}
	const tasks: RtllmTask[] = [];
	let visited = 0;
	function walk(dir: string, depth = 0): void {
		if (depth > 32) throw new Error("RTLLM discovery depth limit exceeded. Choose the benchmark folder.");
		const entries = fs.readdirSync(dir, { withFileTypes: true });
		visited += entries.length;
		if (visited > maxEntries) throw new Error("RTLLM folder is too large. Choose the benchmark folder.");
		const names = new Set(entries.map((e) => e.name));
		if (names.has("design_description.txt") && names.has("testbench.v")) {
			const rel = path.relative(rtllmRoot, dir).replace(/\\/g, "/");
			const parts = rel.split("/");
			const name = parts[parts.length - 1]!;
			const category = parts.slice(0, -1).join("/");
			const refName = entries.find((e) => e.isFile() && /^verified_.*\.v$/i.test(e.name))?.name;
			tasks.push({
				name,
				category,
				dir,
				specFile: path.join(dir, "design_description.txt"),
				testbenchFile: path.join(dir, "testbench.v"),
				...(refName ? { referenceFile: path.join(dir, refName) } : {}),
			});
			return;
		}
		for (const entry of entries) {
			if (entry.isDirectory() && !entry.name.startsWith(".")) {
				walk(path.join(dir, entry.name), depth + 1);
			}
		}
	}
	walk(rtllmRoot);
	return tasks.sort((a, b) => `${a.category}/${a.name}`.localeCompare(`${b.category}/${b.name}`));
}

export function extractVerilogCode(text: string): string {
	const beginMatch = /\[BEGIN\]([\s\S]*?)\[DONE\]/.exec(text);
	if (beginMatch && /\bmodule\b/.test(beginMatch[1]!)) {
		return beginMatch[1]!.trim() + "\n";
	}
	const fenceMatch = /```(?:systemverilog|verilog|sv)?\s*\r?\n([\s\S]*?)```/i.exec(text);
	if (fenceMatch && /\bmodule\b/.test(fenceMatch[1]!)) {
		return fenceMatch[1]!.trim() + "\n";
	}
	const modMatch = /(\bmodule\s+[A-Za-z_]\w*[\s\S]*?\bendmodule\b)/.exec(text);
	if (modMatch) {
		return modMatch[1]!.trim() + "\n";
	}
	return "";
}

export interface VerdictInput {
	compile?: { status: number | null; error?: unknown; signal?: unknown };
	simulate?: { status: number | null; error?: unknown; signal?: unknown };
	output?: string;
	noFile?: boolean;
	timedOut?: boolean;
}

export function parseRtllmVerdict({ compile, simulate, output = "", noFile = false, timedOut = false }: VerdictInput): RtllmVerdict {
	let verdict: RtllmVerdict;
	if (noFile) {
		verdict = "NO_FILE";
	} else if (!compile || compile.error || compile.signal || compile.status === null) {
		verdict = "JUDGE_ERROR";
	} else if (compile.status !== 0) {
		verdict = "COMPILE_ERROR";
	} else if (!simulate || simulate.error || simulate.signal || simulate.status !== 0) {
		verdict = "JUDGE_ERROR";
	} else {
		verdict = /Your\s+Design\s+Passed/i.test(output) ? "PASS" : "MISMATCH";
	}
	return timedOut && verdict !== "PASS" ? "TIME" : verdict;
}

function expandCommand(template: string[], files: string[], out: string): string[] {
	return template.flatMap((part) => (part === "{files}" ? files : [part.replaceAll("{out}", out)]));
}

function formatOutput(res: { stdout?: string | null; stderr?: string | null; error?: Error }): string {
	return (res.stdout ?? "") + (res.stderr ?? "") + (res.error ? `${res.error.message}\n` : "");
}

export function judgeRtllmTask(opts: {
	candidateFiles: string[];
	testbenchFile: string;
	judgeDir: string;
	commands: CommandConfig;
	timedOut?: boolean;
}): RtllmVerdict {
	fs.mkdirSync(opts.judgeDir, { recursive: true });
	const existing = opts.candidateFiles.filter((f) => fs.existsSync(f));
	if (existing.length === 0) {
		fs.writeFileSync(path.join(opts.judgeDir, "judge.log"), "No candidate Verilog file saved.\n");
		return parseRtllmVerdict({ noFile: true, timedOut: opts.timedOut });
	}
	const copiedCandidates: string[] = [];
	for (const src of existing) {
		const dest = path.join(opts.judgeDir, path.basename(src));
		fs.copyFileSync(src, dest);
		copiedCandidates.push(dest);
	}
	const copiedTb = path.join(opts.judgeDir, "testbench.v");
	fs.copyFileSync(opts.testbenchFile, copiedTb);
	const tbDir = path.dirname(opts.testbenchFile);
	for (const entry of fs.readdirSync(tbDir, { withFileTypes: true })) {
		if (entry.isFile() && /\.(dat|hex|mem|txt)$/i.test(entry.name) && entry.name !== "design_description.txt") {
			fs.copyFileSync(path.join(tbDir, entry.name), path.join(opts.judgeDir, entry.name));
		}
	}

	const outFile = path.join(opts.judgeDir, "simulation.out");
	const compileTemplate = opts.commands.compile?.length ? [...opts.commands.compile] : ["iverilog", "-g2012", "-o", "{out}", "{files}"];
	if (!compileTemplate.includes("-g2012")) {
		compileTemplate.splice(1, 0, "-g2012");
	}
	const compileArgs = expandCommand(compileTemplate, [...copiedCandidates, copiedTb], outFile);
	const compile = spawnSync(compileArgs[0]!, compileArgs.slice(1), {
		cwd: opts.judgeDir,
		encoding: "utf8",
		timeout: 30_000,
		maxBuffer: 16 * 1024 * 1024,
		windowsHide: true,
	});
	const compileLog = formatOutput(compile);
	fs.writeFileSync(path.join(opts.judgeDir, "compile.log"), compileLog);

	const simTemplate = opts.commands.simulate?.length ? opts.commands.simulate : ["vvp", "{out}"];
	const simArgs = expandCommand(simTemplate, [], outFile);
	const simulate =
		compile.status === 0 && !compile.error
			? spawnSync(simArgs[0]!, simArgs.slice(1), {
					cwd: opts.judgeDir,
					encoding: "utf8",
					timeout: 30_000,
					maxBuffer: 16 * 1024 * 1024,
					windowsHide: true,
				})
			: undefined;
	const simLog = simulate ? formatOutput(simulate) : "";
	fs.writeFileSync(path.join(opts.judgeDir, "simulate.log"), simLog);
	fs.writeFileSync(path.join(opts.judgeDir, "judge.log"), compileLog + simLog);

	const simTimedOut = Boolean((simulate?.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT");
	return parseRtllmVerdict({
		compile,
		simulate,
		output: simLog,
		timedOut: Boolean(opts.timedOut || simTimedOut),
	});
}

export interface RunnerResult {
	modelCalls: number;
	tokens: number;
	timedOut?: boolean;
	error?: string;
}

export async function runRtllmRaw(opts: {
	workDir: string;
	specText: string;
	taskName: string;
	server: ServerConfig;
	seconds: number;
	fetchFn?: typeof fetch;
}): Promise<RunnerResult> {
	const messages = [
		{
			role: "system",
			content: "You are a Verilog RTL designer. Implement the requested module using the exact module name and ports from the specification. Enclose your Verilog code with [BEGIN] and [DONE].",
		},
		{
			role: "user",
			content: `${opts.specText.trim()}\n\nWrite the complete Verilog module in [BEGIN] ... [DONE].\n`,
		},
	];
	const limit = replyTokenLimit(opts.server);
	const body: Record<string, unknown> = {
		...opts.server.extra,
		...(limit !== undefined ? { max_tokens: limit } : {}),
		model: opts.server.model,
		messages,
		stream: true,
		stream_options: { include_usage: true },
	};
	if (opts.server.temperature !== undefined) body.temperature = opts.server.temperature;

	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), opts.seconds * 1000);
	let text = "";
	let tokens = 0;
	let error: string | undefined;
	try {
		const fetchImpl = opts.fetchFn ?? fetch;
		const response = await fetchImpl(`${opts.server.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				...(opts.server.apiKey ? { authorization: `Bearer ${opts.server.apiKey}` } : {}),
			},
			body: JSON.stringify(body),
			signal: controller.signal,
		});
		if (!response.ok) {
			throw new Error(`Model server answered ${response.status}: ${await response.text()}`);
		}
		const reply = await readReply(response, () => {});
		text = reply.text;
		const usage = reply.usage as { input?: number; output?: number } | undefined;
		tokens = (usage?.input ?? 0) + (usage?.output ?? 0);
	} catch (err) {
		error = (err as Error).message;
	} finally {
		clearTimeout(timer);
	}

	const code = extractVerilogCode(text);
	if (code) {
		fs.writeFileSync(path.join(opts.workDir, `${opts.taskName}.v`), code, "utf8");
	}
	return { modelCalls: 1, tokens, timedOut: controller.signal.aborted, ...(error ? { error } : {}) };
}

export async function runRtllmHarness(opts: {
	workDir: string;
	taskName: string;
	server: ServerConfig;
	serverName: string;
	commands: CommandConfig;
	repoRoot: string;
	seconds: number;
}): Promise<RunnerResult> {
	const taskPrompt = `Read task.md and write the Verilog module it describes to ${opts.taskName}.v using the exact module name and ports from task.md. Compile it and fix every error.`;
	const result = await runAgent({
		agentDir: path.join(opts.repoRoot, "agents", "fpga"),
		workspace: opts.workDir,
		task: taskPrompt,
		server: opts.server,
		serverName: opts.serverName,
		commands: opts.commands,
		runsDir: path.join(opts.workDir, "_traces"),
		protect: ["task.md"],
		maxSeconds: opts.seconds,
	});
	return {
		modelCalls: result.modelCalls,
		tokens: result.lastPromptTokens + result.outputTokens,
		timedOut: result.reason === "time",
		...(result.error ? { error: result.error } : {}),
	};
}

const TSV_HEADER = "when\trun\tsuite\ttask\tserver\tmodel\tmode\tverdict\tpass\tseconds\tmodel_calls\ttokens\n";

export function appendResultsTsv(filePath: string, row: RtllmResultRow): void {
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	if (!fs.existsSync(filePath)) {
		fs.writeFileSync(filePath, TSV_HEADER, "utf8");
	}
	const line = [
		row.when,
		row.run,
		row.suite,
		row.task,
		row.server,
		row.model,
		row.mode,
		row.verdict,
		String(row.pass),
		row.seconds.toFixed(2),
		String(row.modelCalls),
		String(row.tokens),
	].join("\t");
	fs.appendFileSync(filePath, `${line}\n`, "utf8");
}

function findCandidateVerilog(workDir: string): string[] {
	const out: string[] = [];
	function walk(dir: string): void {
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			if (entry.name.startsWith("_") || entry.name === "judge") continue;
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) walk(full);
			else if (/\.(v|sv)$/i.test(entry.name) && entry.name !== "testbench.v") out.push(full);
		}
	}
	walk(workDir);
	return out;
}

export async function runRtllmTask(opts: {
	task: RtllmTask;
	runDir: string;
	mode: "raw" | "harness";
	serverName: string;
	server: ServerConfig;
	commands: CommandConfig;
	resultsTsv: string;
	runId: string;
	repoRoot?: string;
	seconds?: number;
	rawRunner?: (ctx: { workDir: string; specText: string; task: RtllmTask }) => Promise<RunnerResult>;
	harnessRunner?: (ctx: { workDir: string; specText: string; task: RtllmTask }) => Promise<RunnerResult>;
}): Promise<RtllmResultRow> {
	fs.rmSync(opts.runDir, { recursive: true, force: true });
	fs.mkdirSync(opts.runDir, { recursive: true });
	const specText = fs.readFileSync(opts.task.specFile, "utf8");
	fs.writeFileSync(path.join(opts.runDir, "task.md"), specText, "utf8");

	const seconds = opts.seconds ?? opts.server.seconds ?? 120;
	const started = Date.now();
	const runnerRes =
		opts.mode === "raw"
			? opts.rawRunner
				? await opts.rawRunner({ workDir: opts.runDir, specText, task: opts.task })
				: await runRtllmRaw({ workDir: opts.runDir, specText, taskName: opts.task.name, server: opts.server, seconds })
			: opts.harnessRunner
				? await opts.harnessRunner({ workDir: opts.runDir, specText, task: opts.task })
				: await runRtllmHarness({
						workDir: opts.runDir,
						taskName: opts.task.name,
						server: opts.server,
						serverName: opts.serverName,
						commands: opts.commands,
						repoRoot: opts.repoRoot ?? process.cwd(),
						seconds,
					});

	const elapsed = (Date.now() - started) / 1000;
	const candidates = findCandidateVerilog(opts.runDir);
	const verdict = judgeRtllmTask({
		candidateFiles: candidates,
		testbenchFile: opts.task.testbenchFile,
		judgeDir: path.join(opts.runDir, "judge"),
		commands: opts.commands,
		timedOut: runnerRes.timedOut,
	});

	const row: RtllmResultRow = {
		when: new Date().toISOString(),
		run: opts.runId,
		suite: "rtllm",
		task: opts.task.name,
		server: opts.serverName,
		model: opts.server.model,
		mode: opts.mode,
		verdict,
		pass: verdict === "PASS",
		seconds: elapsed,
		modelCalls: runnerRes.modelCalls,
		tokens: runnerRes.tokens,
	};
	appendResultsTsv(opts.resultsTsv, row);
	return row;
}
