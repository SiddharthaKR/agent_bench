import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { VerificationCheck, VerificationKind, VerificationResource, VerificationSummary } from "../shared/api.ts";
import { parseHlsCsynthXml } from "./hls-ii.ts";
import { checkFromOutput, withDeltas } from "./tool-output.ts";
import { summarizeChecks } from "./evidence.ts";

export type HlsStep = "csim" | "csynth" | "cosim" | "export_ip";

export interface HlsFlowConfig {
	top: string;
	sources: string[];
	testbenches: string[];
	clockNs: number;
	part: string;
}

export interface HlsTargets { maxII?: number; maxLatency?: number }

export interface HlsReportMetrics {
	ii?: number;
	latencyCycles?: number;
	estimatedClockNs?: number;
	targetClockNs?: number;
	uncertaintyNs?: number;
	resources?: Partial<Record<VerificationResource, number>>;
}

export interface HlsDiagnostic {
	kind: "memory-port" | "recurrence" | "ii-miss";
	text: string;
	loop?: string;
	targetII?: number;
	achievedII?: number;
	variable?: string;
}

const tag = (xml: string, name: string): number | undefined => {
	const m = new RegExp(`<${name}>\\s*(-?[\\d.]+)\\s*</${name}>`).exec(xml);
	return m ? Number(m[1]) : undefined;
};

/** II, latency, clock and resources from a Vitis HLS csynth.xml; absent facts stay absent. BRAM is reported in 36K tiles. */
export function parseHlsReport(xml: string): HlsReportMetrics {
	const summary = parseHlsCsynthXml(xml);
	const iis = summary.loops.map((l) => l.achievedII).filter((n): n is number => n !== undefined);
	const overall = /<SummaryOfOverallLatency>[\s\S]*?<\/SummaryOfOverallLatency>/.exec(xml)?.[0] ?? "";
	const res = /<AreaEstimates>\s*<Resources>([\s\S]*?)<\/Resources>/.exec(xml)?.[1];
	const num = (name: string) => (res ? tag(res, name) : undefined);
	const bram18 = num("BRAM_18K");
	const resources: Partial<Record<VerificationResource, number>> = {};
	for (const [key, value] of [["lut", num("LUT")], ["ff", num("FF")], ["dsp", num("DSP")], ["uram", num("URAM")], ["bram", bram18 === undefined ? undefined : bram18 / 2]] as const) {
		if (value !== undefined) resources[key] = value;
	}
	const ii = iis.length ? Math.max(...iis) : tag(overall, "Interval-max");
	const estimated = tag(xml, "EstimatedClockPeriod");
	const target = tag(xml, "TargetClockPeriod");
	const uncertainty = tag(xml, "ClockUncertainty");
	return {
		...(ii !== undefined ? { ii } : {}),
		...(summary.overallLatencyMax !== undefined ? { latencyCycles: summary.overallLatencyMax } : {}),
		...(estimated !== undefined ? { estimatedClockNs: estimated } : {}),
		...(target !== undefined ? { targetClockNs: target } : {}),
		...(uncertainty !== undefined ? { uncertaintyNs: uncertainty } : {}),
		...(Object.keys(resources).length ? { resources } : {}),
	};
}

const PIPE_RE = /\[HLS 200-1470\] Pipelining result : Target II = (\d+), Final II = (\d+), Depth = \d+, loop '([^']+)'/;

/** Bottleneck explanations from v++/vitis_hls log lines (II pipelining result, port limits, recurrences). */
export function parseHlsDiagnostics(log: string): HlsDiagnostic[] {
	const lines = log.split(/\r?\n/);
	const out: HlsDiagnostic[] = [];
	const seenVars = new Set<string>();
	lines.forEach((line, i) => {
		const lower = /\[HLS 200-448\] Lower bound of II is (\d+) due to (.*)$/.exec(line);
		if (lower) {
			const arrays = [...new Set([...lower[2]!.matchAll(/on array '(\w+)'/g)].map((m) => m[1]!))];
			const result = lines.slice(i + 1).map((l) => PIPE_RE.exec(l)).find(Boolean);
			out.push({
				kind: "memory-port",
				text: `memory ports on array ${arrays.map((a) => `'${a}'`).join(", ") || "(unknown)"} limit II to ${lower[1]}; partition the array (ARRAY_PARTITION) or reduce accesses per iteration`,
				...(result ? { loop: result[3]!, targetII: Number(result[1]), achievedII: Number(result[2]) } : { achievedII: Number(lower[1]) }),
			});
			return;
		}
		const rec = /\[HLS 200-887\].*?from '(\w+)' operation.*on local variable '(\w+)'/.exec(line);
		if (rec && !seenVars.has(rec[2]!)) {
			seenVars.add(rec[2]!);
			out.push({ kind: "recurrence", variable: rec[2]!, text: `loop-carried dependence through '${rec[2]}': the '${rec[1]}' result feeds the next iteration and cannot meet the clock at the requested II; break it into partial accumulators` });
			return;
		}
		const pipe = PIPE_RE.exec(line);
		if (pipe && Number(pipe[2]) > Number(pipe[1]) && !out.some((d) => d.loop === pipe[3])) {
			out.push({ kind: "ii-miss", loop: pipe[3]!, targetII: Number(pipe[1]), achievedII: Number(pipe[2]), text: `loop '${pipe[3]}' reached II ${pipe[2]} instead of ${pipe[1]}` });
		}
	});
	return out;
}

export interface HlsCsynthInput {
	report: string | undefined;
	log: string;
	exitCode: number | null;
	targets: HlsTargets;
	command: string;
	toolVersion?: string;
}

/** Evidence check for csynth: tool status plus II, latency and timing against targets. */
export function hlsCsynthCheck(input: HlsCsynthInput): VerificationCheck {
	const base = { stepId: "csynth", name: "csynth", kind: "synthesis" as VerificationKind, command: input.command, expectation: "success" as const, ms: 0, ...(input.toolVersion ? { toolVersion: input.toolVersion } : {}) };
	if (!input.report) {
		if (input.exitCode === null || input.exitCode === 0) return { ...base, status: "not_run" };
		const first = input.log.split(/\r?\n/).find((l) => /^ERROR:/.test(l.trim())) ?? input.log.split(/\r?\n/).find((l) => l.trim());
		return { ...base, status: "fail", ...(first ? { firstFailure: first.trim() } : {}) };
	}
	const m = parseHlsReport(input.report);
	const diagnostics = parseHlsDiagnostics(input.log).map((d) => d.text);
	const budget = m.targetClockNs !== undefined ? m.targetClockNs - (m.uncertaintyNs ?? 0) : undefined;
	const slack = budget !== undefined && m.estimatedClockNs !== undefined ? Math.round((budget - m.estimatedClockNs) * 1000) / 1000 : undefined;
	let failure: string | undefined;
	if (input.exitCode) failure = `v++ exited with code ${input.exitCode}`;
	else if (input.targets.maxII !== undefined && (m.ii === undefined || m.ii > input.targets.maxII)) failure = m.ii === undefined ? "II not reported" : `II ${m.ii} exceeds target ${input.targets.maxII}`;
	else if (input.targets.maxLatency !== undefined && (m.latencyCycles === undefined || m.latencyCycles > input.targets.maxLatency)) failure = `latency ${m.latencyCycles ?? "n/a"} exceeds ${input.targets.maxLatency} cycles`;
	else if (slack !== undefined && slack < 0) failure = `estimated clock ${m.estimatedClockNs} ns exceeds ${Math.round(budget! * 1000) / 1000} ns budget`;
	return {
		...base,
		status: failure ? "fail" : "pass",
		...(failure ? { firstFailure: failure } : {}),
		...(slack !== undefined ? { timing: { worstSlackNs: slack, targetClockNs: m.targetClockNs! } } : {}),
		...(m.resources ? { resources: m.resources } : {}),
		hls: { ...(m.ii !== undefined ? { ii: m.ii } : {}), ...(m.latencyCycles !== undefined ? { latencyCycles: m.latencyCycles } : {}), ...(diagnostics.length ? { diagnostics } : {}) },
	};
}

const slash = (f: string) => f.replaceAll("\\", "/");

/** hls_config.cfg for `vitis-run --mode hls` / `v++ -c --mode hls`. */
export function buildHlsConfig(cfg: HlsFlowConfig): string {
	return [
		`part=${cfg.part}`,
		"[hls]",
		"flow_target=vivado",
		`syn.top=${cfg.top}`,
		...cfg.sources.map((f) => `syn.file=${slash(f)}`),
		...cfg.testbenches.map((f) => `tb.file=${slash(f)}`),
		`clock=${cfg.clockNs}`,
		"package.output.format=ip_catalog",
		"",
	].join("\n");
}

export type HlsStepRunner = (step: HlsStep, cwd: string, workDir: string) => Promise<{ exitCode: number | null; output: string; report?: string }>;

const STEP_ARGS: Record<HlsStep, { tool: "vitis-run" | "v++"; args: string[] }> = {
	csim: { tool: "vitis-run", args: ["--mode", "hls", "--csim"] },
	csynth: { tool: "v++", args: ["-c", "--mode", "hls"] },
	cosim: { tool: "vitis-run", args: ["--mode", "hls", "--cosim"] },
	export_ip: { tool: "vitis-run", args: ["--mode", "hls", "--package"] },
};
const CFG = "hls_config.cfg";
const WORK = "hls_work";

function stepCommand(step: HlsStep): string {
	const s = STEP_ARGS[step];
	return `${s.tool} ${[...s.args, "--config", CFG, "--work_dir", WORK].join(" ")}`;
}

/** Directory holding vitis-run/v++, from VITIS_BIN, PATH, or a standard AMD install location. */
export function findVitisBin(): string | undefined {
	const exe = process.platform === "win32" ? "vitis-run.bat" : "vitis-run";
	const dirs = [process.env.VITIS_BIN, ...(process.env.PATH ?? "").split(path.delimiter)];
	for (const root of ["C:/AMDDesignTools", "C:/Xilinx", "/tools/Xilinx", "/opt/Xilinx"]) {
		try { for (const v of readdirSync(root).sort().reverse()) dirs.push(path.join(root, v, "Vitis", "bin"), path.join(root, "Vitis", v, "bin")); } catch { /* absent */ }
	}
	return dirs.find((d) => d && existsSync(path.join(d, exe)));
}

/** Real runner: shells out to Vitis; the unit tests inject a fake instead. */
export function vitisRunner(bin: string, timeoutMs = 20 * 60_000): HlsStepRunner {
	return async (step, cwd, workDir) => {
		const { tool, args } = STEP_ARGS[step];
		const full = [...args, "--config", CFG, "--work_dir", workDir];
		const [program, programArgs] = process.platform === "win32" ? ["cmd.exe", ["/c", `${tool}.bat`, ...full]] as const : [path.join(bin, tool), full] as const;
		const result = await new Promise<{ exitCode: number | null; output: string }>((resolve) => {
			const child = spawn(program, [...programArgs], { cwd, env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}` }, windowsHide: true });
			let output = "";
			child.stdout.on("data", (d) => { output += d; });
			child.stderr.on("data", (d) => { output += d; });
			const timer = setTimeout(() => { child.kill(); output += "\nERROR: timed out\n"; }, timeoutMs);
			child.on("close", (code) => { clearTimeout(timer); resolve({ exitCode: code, output }); });
			child.on("error", (err) => { clearTimeout(timer); resolve({ exitCode: null, output: `ERROR: ${err.message}` }); });
		});
		const report = step === "csynth" ? await readFile(path.join(cwd, workDir, "hls", "syn", "report", "csynth.xml"), "utf8").catch(() => undefined) : undefined;
		return { ...result, ...(report ? { report } : {}) };
	};
}

export interface HlsFlowOptions extends HlsFlowConfig {
	steps: HlsStep[];
	targets: HlsTargets;
	/** Checks from an accepted baseline run; enables `deltas`. */
	baseline?: readonly VerificationCheck[];
	/** Directory holding sources; default cwd. */
	cwd?: string;
}

/** Run C-reference csim -> csynth -> cosim -> export_ip, each step an evidence check; later steps are NOT RUN after a failure. */
export async function runHlsFlow(options: HlsFlowOptions, runner: HlsStepRunner): Promise<VerificationSummary> {
	const cwd = options.cwd ?? ".";
	await mkdir(cwd, { recursive: true });
	await writeFile(path.join(cwd, CFG), buildHlsConfig(options));
	const checks: VerificationCheck[] = [];
	let stopped = false;
	for (const step of options.steps) {
		const command = stepCommand(step);
		if (stopped) {
			checks.push({ stepId: step, name: step, kind: step === "csynth" ? "synthesis" : step === "export_ip" ? "command" : "simulation", status: "not_run", command, expectation: "success", ms: 0 });
			continue;
		}
		const run = await runner(step, cwd, WORK);
		const check = step === "csynth"
			? hlsCsynthCheck({ report: run.report, log: run.output, exitCode: run.exitCode, targets: options.targets, command })
			: { ...checkFromOutput({ kind: step === "export_ip" ? "command" : "simulation", name: step, command, output: run.output, exitCode: run.exitCode }), stepId: step };
		checks.push(check);
		if (check.status === "fail") stopped = true;
	}
	const synth = checks.find((c) => c.name === "csynth");
	const summary: VerificationSummary = {
		...summarizeChecks(checks),
		reproduction: options.steps.map(stepCommand).join(" && "),
		...(synth?.hls?.latencyCycles !== undefined || options.targets.maxLatency !== undefined
			? { latency: { ...(options.targets.maxLatency !== undefined ? { declared: options.targets.maxLatency } : {}), ...(synth?.hls?.latencyCycles !== undefined ? { observed: synth.hls.latencyCycles } : {}) } }
			: {}),
	};
	return options.baseline ? withDeltas(summary, options.baseline) : summary;
}
