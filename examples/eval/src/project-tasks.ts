import { chmod, copyFile, cp, mkdir, readFile } from "node:fs/promises";
import { hashJson } from "../../../src/run-record.ts";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { findVivado } from "../../../src/fpga/vivado-loop.ts";
import { findVitisBin } from "../../../src/fpga/hls-flow.ts";
import { checkHlsTask } from "./hls-check.ts";
import { checkTimingTask, validateTimingSpec, type TimingSpec } from "./timing-check.ts";

export interface ProjectTask {
	project: "pyrpl" | "rfsoc" | "rtl-debug" | "timing" | "hls" | "factory";
	split?: "dev" | "heldout" | "acceptance";
	files: string[];
	/** Trusted workflow inputs copied into the workspace alongside the files being scored. */
	supportFiles?: string[];
	/** Optional public reproducer in supportFiles. Keep the final judge in check/. */
	publicCheck?: string;
	seconds: number;
	check: {kind: "icarus" | "script" | "vivado" | "timing" | "hls"; file: string};
	/** Required for `timing` checks: Vivado flow, declared latency and resource budget. */
	timing?: TimingSpec;
}

function safePath(value: unknown): value is string {
	return typeof value === "string" && value.split("/").every(part => /^[\w.-]+$/.test(part) && part !== "." && part !== "..");
}

export function validateTask(value: unknown): ProjectTask {
	const task = value as Partial<ProjectTask> | null;
	if (!task || !["pyrpl","rfsoc","rtl-debug","timing","hls","factory"].includes(String(task.project)) ||
		(task.split !== undefined && !["dev","heldout","acceptance"].includes(String(task.split))) ||
		!Array.isArray(task.files) || !task.files.length || !task.files.every(safePath) ||
		new Set(task.files).size !== task.files.length || !Number.isInteger(task.seconds) || Number(task.seconds) <= 0 ||
		(task.supportFiles !== undefined && (!Array.isArray(task.supportFiles) || !task.supportFiles.every(safePath) ||
			new Set([...task.files, ...task.supportFiles]).size !== task.files.length + task.supportFiles.length)) ||
		(task.publicCheck !== undefined && (!safePath(task.publicCheck) || !task.supportFiles?.includes(task.publicCheck))) ||
		!task.check || !["icarus","script","vivado","timing","hls"].includes(task.check.kind) || !safePath(task.check.file) ||
		(task.check.kind === "timing") !== (task.timing !== undefined) || (task.timing !== undefined && !validateTimingSpec(task.timing,safePath))) {
		throw Error("Invalid project task manifest.");
	}
	return task as ProjectTask;
}

export interface CheckResult { ok: boolean; text: string }
function command(program: string, args: string[], cwd: string): CheckResult {
	const result = spawnSync(program, args, {cwd, encoding:"utf8", timeout:30000, windowsHide:true});
	return {ok: result.status === 0, text:[result.stdout,result.stderr,result.error?.message].filter(Boolean).join("\n").trim()};
}

export async function checkProject(task: ProjectTask, workspace: string, checks: string, build: string): Promise<CheckResult> {
	await mkdir(build,{recursive:true});
	const file = path.resolve(checks,task.check.file);
	let result: CheckResult;
	if (task.check.kind === "timing") return checkTimingTask(task,workspace,checks,build);
	if (task.check.kind === "hls") return checkHlsTask(task,workspace,checks,build);
	if (task.check.kind === "icarus") {
		const simulation = path.resolve(build,"simulation.out");
		const compile = command("iverilog", ["-g2012","-s","tb","-o",simulation,...task.files,file],workspace);
		if (!compile.ok) return {ok:false,text:"COMPILE_ERROR\n"+compile.text};
		result = command("vvp",[simulation],workspace);
	} else if (task.check.kind === "vivado") {
		result = command("vivado",["-mode","batch","-source",file],workspace);
	} else {
		result = command(process.execPath,[file],workspace);
	}
	return {ok:result.ok && /^PASS\b/m.test(result.text) && !/^FAIL\b/m.test(result.text),text:result.text};
}

interface TaskOptions {taskDir: string; source: string; folder: string; hasVivado?: () => boolean}
export async function runProjectTask(options: TaskOptions, solve: (workspace: string, prompt: string, task: ProjectTask, check: () => Promise<CheckResult>) => Promise<void>) {
	const { taskDir, source, folder } = options;
	const task = validateTask(JSON.parse(await readFile(path.join(taskDir,"task.json"),"utf8")));
	const started = Date.now();
	const workspace = path.resolve(folder,"work");
	await mkdir(path.dirname(folder),{recursive:true});
	await mkdir(folder,{recursive:false});
	if ((task.check.kind === "vivado" || task.check.kind === "timing") && !(options.hasVivado?.() ?? (task.check.kind === "timing" ? findVivado() !== undefined : command("vivado",["-version"],folder).ok))) {
		return {verdict:"skipped: needs Vivado",seconds:0,text:""};
	}
	if (task.check.kind === "hls" && findVitisBin() === undefined) return {verdict:"skipped: needs Vitis HLS",seconds:0,text:""};
	await mkdir(workspace);
	for (const file of [...task.files, ...(task.supportFiles ?? [])]) {
		const target = path.join(workspace,file);
		await mkdir(path.dirname(target),{recursive:true});
		await copyFile(path.join(source,file),target);
		await chmod(target, 0o644);
	}
	const checks = path.join(taskDir,"check");
	const build = path.join(folder,"build");
	const runReproducer = task.publicCheck
		? () => checkProject({ ...task, check: { kind: "script", file: task.publicCheck! } }, workspace, workspace, build)
		: () => checkProject(task,workspace,checks,build);
	const filesRevision = async () => hashJson(Object.fromEntries(await Promise.all(task.files.map(async file => [file, await readFile(path.join(workspace,file),"utf8").catch(() => null)] as const))));
	await solve(workspace,await readFile(path.join(taskDir,"task.md"),"utf8"),task,runReproducer);
	const deliveredRevision = await filesRevision();
	const privateCopy = path.join(folder,"check");
	await cp(checks,privateCopy,{recursive:true,filter:file => path.basename(file) !== "reference"});
	const judgedRevision = await filesRevision();
	const result = await checkProject(task,workspace,privateCopy,build);
	// Both revisions cover the scored files: the evaluator withholds a verdict the judge reached on other bytes than were delivered.
	return {verdict:result.ok ? "PASS" : "FAIL",seconds:(Date.now()-started)/1000,text:result.text,deliveredFilesRevision:deliveredRevision,judgedFilesRevision:judgedRevision};
}
