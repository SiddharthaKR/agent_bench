import { readFile } from "node:fs/promises";
import { hlsLauncher, templates } from "./command-presets.ts";
import path from "node:path";
import type { CloudPolicy } from "./shared/cloud.ts";
import type { VerificationKind } from "./shared/api.ts";
import { parseTimingGoals, type TimingGoals } from "./fpga/timing-goals.ts";

export const COMMAND_NAME_RE = /^[a-z][a-z0-9_-]{0,31}$/;
export const DEFAULT_COMMAND_SECONDS = 600;
export const MAX_COMMAND_SECONDS = 7200;

export interface ProjectCommand {
	name: string;
	run: string;
	label: string;
	seconds: number;
	agentTool: boolean;
	/** Let a workflow use the process exit code as the gate verdict. */
	exitCodeOnly?: boolean;
}

export interface ProjectConfig {
	commands: ProjectCommand[];
	agentTools: string[];
	cloudPolicy?: CloudPolicy;
	/** Check kinds that must pass before a source edit counts as verified. */
	requiredChecks?: VerificationKind[];
	/** Target clocks, allowed latency and resource ceilings read by the Vivado loop. */
	timingGoals?: TimingGoals;
}

const REQUIRED_CHECK_KINDS: readonly VerificationKind[] = ["compile", "lint", "simulation", "synthesis", "implementation", "timing"];

export type ParseProjectResult =
	| { ok: true; config: ProjectConfig }
	| { ok: false; error: string };

export function parseProjectConfig(raw: string): ParseProjectResult {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch (error) {
		return { ok: false, error: `project.json is not valid JSON: ${(error as Error).message}` };
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		return { ok: false, error: "project.json must be a JSON object." };
	}
	const obj = parsed as Record<string, unknown>;
	const rawCommands = obj.commands;
	if (rawCommands !== undefined && (typeof rawCommands !== "object" || rawCommands === null || Array.isArray(rawCommands))) {
		return { ok: false, error: "project.json: \"commands\" must be an object." };
	}

	const rawAgentTools = obj.agentTools;
	const agentTools: string[] = [];
	if (rawAgentTools !== undefined) {
		if (!Array.isArray(rawAgentTools) || !rawAgentTools.every((item) => typeof item === "string")) {
			return { ok: false, error: "project.json: \"agentTools\" must be a list of command names." };
		}
		for (const name of rawAgentTools) {
			if (!COMMAND_NAME_RE.test(name)) {
				return { ok: false, error: `project.json: invalid command name "${name}" in agentTools.` };
			}
			if (!agentTools.includes(name)) agentTools.push(name);
		}
	}

	const agentSet = new Set(agentTools);
	const commands: ProjectCommand[] = [];
	const defined = new Set<string>();
	for (const [name, entry] of Object.entries((rawCommands as Record<string, unknown>) ?? {})) {
		if (!COMMAND_NAME_RE.test(name)) {
			return { ok: false, error: `project.json: invalid command name "${name}" (use lowercase letters, digits, _ or -).` };
		}
		defined.add(name);
		if (typeof entry === "string") {
			const run = entry.trim();
			if (!run) return { ok: false, error: `project.json: command "${name}" has an empty command.` };
			commands.push({ name, run, label: name, seconds: DEFAULT_COMMAND_SECONDS, agentTool: agentSet.has(name) });
			continue;
		}
		if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
			return { ok: false, error: `project.json: command "${name}" must be a string or an object.` };
		}
		const spec = entry as Record<string, unknown>;
		if (typeof spec.run !== "string" || !spec.run.trim()) {
			return { ok: false, error: `project.json: command "${name}" is missing "run".` };
		}
		const label = typeof spec.label === "string" && spec.label.trim() ? spec.label.trim() : name;
		let seconds = DEFAULT_COMMAND_SECONDS;
		if (spec.seconds !== undefined) {
			if (typeof spec.seconds !== "number" || !Number.isFinite(spec.seconds) || spec.seconds <= 0) {
				return { ok: false, error: `project.json: command "${name}" has invalid "seconds".` };
			}
			seconds = Math.min(MAX_COMMAND_SECONDS, Math.floor(spec.seconds));
		}
		if (spec.exitCodeOnly !== undefined && typeof spec.exitCodeOnly !== "boolean") {
			return { ok: false, error: `project.json: command "${name}" must set "exitCodeOnly" to a boolean.` };
		}
		commands.push({ name, run: spec.run.trim(), label, seconds, agentTool: agentSet.has(name), ...(spec.exitCodeOnly ? { exitCodeOnly: true } : {}) });
	}

	for (const name of agentTools) {
		if (!defined.has(name)) {
			return { ok: false, error: `project.json: agentTools lists unknown command "${name}".` };
		}
	}

	let cloudPolicy: CloudPolicy | undefined;
	if (obj.cloudPolicy !== undefined) {
		if (obj.cloudPolicy !== "never" && obj.cloudPolicy !== "ask" && obj.cloudPolicy !== "auto") {
			return { ok: false, error: "project.json: \"cloudPolicy\" must be \"never\", \"ask\", or \"auto\"." };
		}
		cloudPolicy = obj.cloudPolicy;
	}

	let requiredChecks: VerificationKind[] | undefined;
	if (obj.requiredChecks !== undefined) {
		const list = obj.requiredChecks;
		if (!Array.isArray(list) || list.some((k) => !REQUIRED_CHECK_KINDS.includes(k as VerificationKind))) {
			return { ok: false, error: `project.json: "requiredChecks" must list only ${REQUIRED_CHECK_KINDS.join(", ")}.` };
		}
		requiredChecks = list as VerificationKind[];
	}

	let timingGoals: TimingGoals | undefined;
	if (obj.timingGoals !== undefined) {
		const goals = parseTimingGoals(obj.timingGoals);
		if (!goals.ok) return { ok: false, error: goals.error };
		timingGoals = goals.goals;
	}

	return { ok: true, config: { commands, agentTools, ...(cloudPolicy ? { cloudPolicy } : {}), ...(requiredChecks ? { requiredChecks } : {}), ...(timingGoals ? { timingGoals } : {}) } };
}

export async function loadProjectConfig(folder: string): Promise<{ exists: boolean; config: ProjectConfig; error?: string }> {
	const file = path.join(folder, "project.json");
	let raw: string;
	try {
		raw = await readFile(file, "utf8");
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === "ENOENT" || code === "ENOTDIR") {
			return { exists: false, config: { commands: [], agentTools: [] } };
		}
		return { exists: true, config: { commands: [], agentTools: [] }, error: (error as Error).message };
	}
	const parsed = parseProjectConfig(raw);
	if (!parsed.ok) return { exists: true, config: { commands: [], agentTools: [] }, error: parsed.error };
	return { exists: true, config: parsed.config };
}

export function projectTemplateJson(): string {
	return `${JSON.stringify({
		templates,
		_comment: "Example commands: Vivado sim, synth and timing, Vitis HLS, a Python plot script and a DOCA (meson/ninja) build. Edit the paths. Names in agentTools are commands the agent may run itself.",
		commands: {
			sim: {
				run: "xvlog -sv ip/*.sv tb/*.sv && xelab -debug typical tb_top -s top_sim && xsim top_sim -runall",
				label: "Sim",
				seconds: 600,
			},
			synth: {
				run: "vivado -mode batch -source scripts/synth.tcl",
				label: "Synth",
				seconds: 1800,
			},
			timing: {
				run: "vivado -mode batch -source check_timing.tcl",
				label: "Timing",
				seconds: 600,
			},
			hls: {
				run: `${hlsLauncher} scripts/hls.tcl`,
				label: "HLS",
				seconds: 1800,
			},
			plot: {
				run: "python3 scripts/plot.py sim_out.csv plot.png",
				label: "Plot",
				seconds: 120,
			},
			doca: {
				run: "meson setup build --reconfigure && ninja -C build",
				label: "DOCA build",
				seconds: 900,
			},
		},
		agentTools: ["sim"],
	}, null, "\t")}\n`;
}

export function upsertProjectCommand(
	existingRaw: string | null,
	input: { name: string; run: string; label?: string; seconds?: number; agentTool?: boolean },
): string {
	const name = input.name.trim();
	if (!COMMAND_NAME_RE.test(name)) {
		throw new Error(`Invalid command name "${name}". Use lowercase letters, digits, _ or -.`);
	}
	const run = input.run.trim();
	if (!run) throw new Error("Command cannot be empty.");
	const base: Record<string, unknown> = existingRaw ? (JSON.parse(existingRaw) as Record<string, unknown>) : {};
	if (!base || typeof base !== "object" || Array.isArray(base)) throw new Error("project.json must be a JSON object.");
	const commands = (base.commands && typeof base.commands === "object" && !Array.isArray(base.commands))
		? { ...(base.commands as Record<string, unknown>) }
		: {};
	const seconds = input.seconds && Number.isFinite(input.seconds) && input.seconds > 0
		? Math.min(MAX_COMMAND_SECONDS, Math.floor(input.seconds))
		: DEFAULT_COMMAND_SECONDS;
	const label = input.label?.trim() || name;
	const previous = commands[name];
	const exitCodeOnly = previous && typeof previous === "object" && (previous as Record<string, unknown>).exitCodeOnly === true;
	commands[name] = { run, label, seconds, ...(exitCodeOnly ? { exitCodeOnly: true } : {}) };
	base.commands = commands;
	const agentTools = Array.isArray(base.agentTools) ? [...base.agentTools.filter((x): x is string => typeof x === "string")] : [];
	if (input.agentTool && !agentTools.includes(name)) agentTools.push(name);
	else if (input.agentTool === false) {
		const idx = agentTools.indexOf(name);
		if (idx >= 0) agentTools.splice(idx, 1);
	}
	if (agentTools.length > 0 || base.agentTools !== undefined) base.agentTools = agentTools;
	const text = `${JSON.stringify(base, null, "\t")}\n`;
	const checked = parseProjectConfig(text);
	if (!checked.ok) throw new Error(checked.error);
	return text;
}
