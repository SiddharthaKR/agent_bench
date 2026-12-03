import { execFile } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { discoverRtllmTasks } from "./bench/rtllm.ts";
import { evalProblems } from "./eval-run.ts";
import { findVivado } from "../../../src/fpga/vivado-loop.ts";
import { findVitisBin } from "../../../src/fpga/hls-flow.ts";
import { validateTask } from "./project-tasks.ts";
import { loadRossSetup } from "./ross-setup.ts";
import type { EvalCatalog, EvalSuiteInfo } from "./dashboard-types.ts";

const EVAL_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const probes = new Map<string, { time: number; value: Promise<boolean> }>();
function file(target: string) { try { return statSync(target).isFile(); } catch { return false; } }
function directory(target: string) { try { return statSync(target).isDirectory(); } catch { return false; } }

export function findBash(): string | undefined {
	const candidates = [process.env.GIT_BASH_PATH, ...(process.platform === "win32"
		? [path.join(process.env.ProgramFiles || "C:/Program Files", "Git", "bin", "bash.exe"), "C:/Program Files (x86)/Git/bin/bash.exe"]
		: ["/bin/bash", "/usr/bin/bash"])];
	return candidates.find((candidate): candidate is string => Boolean(candidate && path.isAbsolute(candidate) && file(candidate)));
}

function probe(program: string, args: string[]): Promise<boolean> {
	const key = JSON.stringify([program, args, process.env.PATH]);
	const cached = probes.get(key);
	if (cached && Date.now() - cached.time < 15_000) return cached.value;
	const value = new Promise<boolean>(resolve => {
		execFile(program, args, { windowsHide: true, timeout: 2500, maxBuffer: 64_000 }, error => resolve(!error));
	});
	probes.set(key, { time: Date.now(), value });
	return value;
}

export interface CatalogOptions {
	evalRoot?: string;
	probe?: (program: string, args: string[]) => Promise<boolean>;
	verilogProblems?: () => { dev: string[]; heldout: string[] };
	bash?: string;
	/** Overrides Vitis HLS detection (tests). */
	hasVitis?: boolean;
	/** Optional config.local.json path for Ross readiness check. */
	configLocalPath?: string;
}

export async function readEvalCatalog(repoRoot: string, query: URLSearchParams, options: CatalogOptions = {}): Promise<EvalCatalog> {
	const evalRoot = options.evalRoot ?? EVAL_ROOT;
	const check = options.probe ?? probe;
	const bash = Object.hasOwn(options, "bash") ? options.bash : findBash();
	const [iverilog, vvp, python3, docker, vivado] = await Promise.all([
		check("iverilog", ["-V"]), check("vvp", ["-V"]),
		check(process.env.PYTHON_BIN || "python3", ["--version"]),
		check("docker", ["info", "--format", "{{.ServerVersion}}"]), check("vivado", ["-version"]),
	]);
	const python = python3 || await check("python", ["--version"]);
	const simulatorIssues = [!iverilog && "Icarus Verilog (iverilog) is not available on PATH.", !vvp && "Icarus runtime (vvp) is not available on PATH."].filter((value): value is string => Boolean(value));
	const verilog: EvalSuiteInfo = { id: "verilog-eval", name: "VerilogEval", description: "Run raw or harness workflows on the VerilogEval problem splits.", ready: false, issues: [...simulatorIssues], tasks: [] };
	try {
		const problems = (options.verilogProblems ?? evalProblems)();
		verilog.tasks = [...problems.dev.map(id => ({ id, name: id, set: "dev" })), ...problems.heldout.map(id => ({ id, name: id, set: "heldout" }))];
		if (!verilog.tasks.length) verilog.issues.push("The VerilogEval dataset has no problems.");
	} catch (error) { verilog.issues.push(error instanceof Error ? error.message : "The VerilogEval dataset is unavailable."); }
	verilog.ready = verilog.issues.length === 0;

	const rtRoot = path.resolve(query.get("rtllmRoot") || process.env.RTLLM_ROOT || path.join(process.env.BENCH_ROOT || path.join(repoRoot, "external"), "rtllm"));
	const rtllm: EvalSuiteInfo = { id: "rtllm", name: "RTLLM", description: "Score raw model or FPGA harness runs. Unsupported upstream tasks are excluded.", ready: false, issues: [...simulatorIssues], tasks: [] };
	try {
		let exclusions: Record<string, string> = {};
		const exclusionFile = path.join(evalRoot, "scripts", "bench", "rtllm-known-bad.json");
		if (file(exclusionFile)) exclusions = JSON.parse(readFileSync(exclusionFile, "utf8")) as Record<string, string>;
		rtllm.tasks = discoverRtllmTasks(rtRoot).filter(task => !Object.hasOwn(exclusions, task.name)).map(task => {
			const id = [task.category, task.name].filter(Boolean).join("/"); return { id, name: id };
		});
		if (!rtllm.tasks.length) rtllm.issues.push(`No supported RTLLM tasks found at ${rtRoot}.`);
	} catch { rtllm.issues.push(`RTLLM tasks are unavailable at ${rtRoot}. Set the benchmark root to your RTLLM checkout.`); }
	rtllm.ready = rtllm.issues.length === 0;

	const cvdpRoot = path.resolve(query.get("cvdpRoot") || process.env.CVDP_ROOT || path.join(process.env.BENCH_ROOT || path.join(repoRoot, "external"), "cvdp"));
	const cvdpMode = query.get("cvdpMode") === "harness" ? "agentic" : "nonagentic";
	const cvdpDataset = path.resolve(query.get("cvdpDataset") || path.join(cvdpRoot, "example_dataset", `cvdp_v1.1.0_example_${cvdpMode}_code_generation_no_commercial.jsonl`));
	const cvdp: EvalSuiteInfo = { id: "cvdp", name: "CVDP", description: "Run NVIDIA's CVDP runner with a raw model or the Agent Bench container.", ready: false, issues: [], tasks: [] };
	if (!file(path.join(cvdpRoot, "run_benchmark.py"))) cvdp.issues.push(`CVDP is unavailable at ${cvdpRoot}. Set the benchmark root to its checkout.`);
	if (!bash || !await check(bash, ["--version"])) cvdp.issues.push("A working Bash shell is required (Git Bash on Windows).");
	if (!python) cvdp.issues.push("Python is required. Use an environment with CVDP's dependencies installed.");
	if (!docker) cvdp.issues.push("Docker is not available or its engine is stopped. Start Docker before running CVDP.");
	if (!file(cvdpDataset)) cvdp.issues.push(`CVDP dataset is unavailable: ${cvdpDataset}. Select a dataset file or install the example dataset.`);
	if (/_commercial/.test(path.basename(cvdpDataset)) && !/_no_commercial/.test(path.basename(cvdpDataset))) cvdp.issues.push("This runner supports the no-commercial-tool dataset; select that subset.");
	cvdp.ready = cvdp.issues.length === 0;

	const project: EvalSuiteInfo = { id: "project", name: "Project tasks", description: "Evaluate SystemVerilog debugging, timing and HLS repairs plus changes in fresh copies of PyRPL and private target RFSoC repository files.", ready: false, issues: [], tasks: [] };
	for (const [name, source] of [["rtl-debug", path.join(evalRoot, "fixtures", "rtl-debug")], ["timing", path.join(evalRoot, "fixtures", "timing")], ["hls", path.join(evalRoot, "fixtures", "hls")], ["pyrpl", query.get("pyrplSource")], ["zcu208", query.get("zcu208Source")]] as const) {
		const taskRoot = path.join(evalRoot, "tasks", name);
		if (!directory(taskRoot)) continue;
		if (!source) continue;
		if (!directory(source)) { project.issues.push(`${name === "zcu208" ? "private target RFSoC" : name} source folder does not exist.`); continue; }
		for (const entry of readdirSync(taskRoot, { withFileTypes: true })) {
			if (!entry.isDirectory()) continue;
			try {
				const task = validateTask(JSON.parse(readFileSync(path.join(taskRoot, entry.name, "task.json"), "utf8")));
				if (task.project !== name || !task.files.every(relative => file(path.join(source, relative)))) continue;
				if (((task.check.kind === "icarus" || task.check.kind === "timing") && simulatorIssues.length) || (task.check.kind === "vivado" && !vivado) || (task.check.kind === "hls" && !(options.hasVitis ?? findVitisBin() !== undefined)) || (task.check.kind === "timing" && !vivado && (options.probe !== undefined || findVivado() === undefined))) continue;
				project.tasks.push({ id: `${name}/${entry.name}`, name: `${name}/${entry.name}`, set: task.split ?? name });
			} catch { /* Invalid manifests are not runnable. */ }
		}
	}
	project.tasks.sort((a, b) => a.id.localeCompare(b.id));
	if (!project.tasks.length) project.issues.push("Provide a repository source folder containing the task files. Matching tasks also need their simulator or Vivado on PATH.");
	project.ready = project.tasks.length > 0 && project.issues.length === 0;
	let ross: { ready: boolean; issue?: string };
	try {
		await loadRossSetup(options.configLocalPath ?? process.env.AGENT_BENCH_CONFIG_LOCAL, repoRoot);
		ross = { ready: true };
	} catch (error) {
		ross = { ready: false, issue: error instanceof Error ? error.message : String(error) };
	}
	return { suites: [{ id: "performance", name: "Model and hardware", description: "Measure first-token latency, decode throughput, prefill and concurrency on your model servers.", ready: true, issues: [], tasks: [] }, verilog, rtllm, cvdp, project], ross };
}
