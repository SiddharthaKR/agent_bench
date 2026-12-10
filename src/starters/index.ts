import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { detectStarter } from "./detect.ts";
import {
	buildFactoryProject,
	buildGitHdlRepo,
	buildVitisApp,
	buildVitisHlsNew,
	buildVivadoBdRef,
	buildVivadoExisting,
	buildVivadoNew,
} from "./templates.ts";
import {
	PART_PRESETS,
	type ApplyStarterResult,
	type PlannedFile,
	type StarterFileEntry,
	type StarterId,
	type StarterInfo,
} from "./types.ts";

export { detectStarter } from "./detect.ts";
export { BOARD_PRESETS, PART_PRESETS } from "./types.ts";
export type * from "./types.ts";

const STARTERS: StarterInfo[] = [
	{
		id: "vivado-new",
		label: "New Vivado project",
		summary: "SV/Verilog/VHDL skeleton, testbench, XDC, Tcl scripts, project.json, AGENTS.md, .gitignore.",
		fields: [
			{ name: "name", label: "Project name", kind: "text", defaultValue: "fpga_proj", required: true },
			{ name: "part", label: "Part preset", kind: "select", defaultValue: PART_PRESETS[0]!.value, options: PART_PRESETS },
			{ name: "customPart", label: "Custom part (if selected)", kind: "text", defaultValue: "", placeholder: "e.g. xczu7ev-ffvc1156-2-e" },
			{ name: "top", label: "Top module", kind: "text", defaultValue: "fpga_top", required: true },
			{
				name: "language",
				label: "Language",
				kind: "select",
				defaultValue: "sv",
				options: [
					{ value: "sv", label: "SystemVerilog" },
					{ value: "verilog", label: "Verilog" },
					{ value: "vhdl", label: "VHDL" },
				],
			},
		],
	},
	{
		id: "vivado-existing",
		label: "Existing Vivado project",
		summary: "Detects .xpr or Tcl; adds missing project.json, export_bd.tcl, AGENTS.md, .gitignore.",
		fields: [
			{ name: "top", label: "Top module (optional override)", kind: "text", defaultValue: "" },
			{ name: "part", label: "Part (optional override)", kind: "text", defaultValue: "" },
		],
	},
	{
		id: "vivado-bd-ref",
		label: "Vivado BD (Tcl) reference",
		summary: "Any Vivado block design kept in Tcl: detects build/timing scripts, makefile, IPs, and free address range.",
		fields: [],
	},
	{
		id: "vitis-hls-new",
		label: "New Vitis HLS kernel",
		summary: "C++ kernel + header, golden testbench, hls.tcl, hls_config.cfg, project.json, AGENTS.md.",
		fields: [
			{ name: "name", label: "Project name", kind: "text", defaultValue: "hls_proj", required: true },
			{ name: "top", label: "Top function", kind: "text", defaultValue: "kernel_top", required: true },
			{ name: "part", label: "Part preset", kind: "select", defaultValue: PART_PRESETS[0]!.value, options: PART_PRESETS },
			{ name: "customPart", label: "Custom part (if selected)", kind: "text", defaultValue: "", placeholder: "e.g. xczu7ev-ffvc1156-2-e" },
			{ name: "clock", label: "Clock period (ns)", kind: "text", defaultValue: "10", required: true },
			{
				name: "interfaceMode",
				label: "Data interface",
				kind: "select",
				defaultValue: "axis",
				options: [
					{ value: "axis", label: "AXI4-Stream (axis)" },
					{ value: "m_axi", label: "AXI4 Master (m_axi)" },
				],
			},
		],
	},
	{
		id: "vitis-app",
		label: "Vitis application",
		summary: "Bare-metal or Linux app on an XSA: unified Python API + xsct scripts, main.c, project.json.",
		fields: [
			{ name: "xsa", label: "XSA path (relative)", kind: "text", defaultValue: "hw/base.xsa", required: true },
			{
				name: "processor",
				label: "Processor",
				kind: "select",
				defaultValue: "psu_cortexa53_0",
				options: [
					{ value: "psu_cortexa53_0", label: "psu_cortexa53_0" },
					{ value: "psu_cortexr5_0", label: "psu_cortexr5_0" },
				],
			},
			{
				name: "os",
				label: "OS",
				kind: "select",
				defaultValue: "standalone",
				options: [
					{ value: "standalone", label: "standalone (bare-metal)" },
					{ value: "linux", label: "linux" },
				],
			},
		],
	},
	{
		id: "git-hdl-repo",
		label: "Git HDL repository",
		summary: "Any existing Git HDL repo: detects HDL/TB folders and build scripts; writes sim and lint commands.",
		fields: [
			{ name: "module", label: "Module under test", kind: "text", defaultValue: "top" },
		],
	},
	{
		id: "factory-project",
		label: "Factory project",
		summary: "Empty, board-neutral factory project: TASK.md, workflow.json, checks, placeholder RTL and wrapper. Open its workflow in Workflows and type a task.",
		fields: [
			{
				name: "part",
				label: "Part preset",
				kind: "select",
				defaultValue: "",
				options: [{ value: "", label: "Fill in later (<PART> placeholder)" }, ...PART_PRESETS],
			},
			{ name: "customPart", label: "Custom part (if selected)", kind: "text", defaultValue: "", placeholder: "e.g. xczu7ev-ffvc1156-2-e" },
		],
	},
	{
		id: "factory-kcu116-press",
		label: "KCU116 press counter (Factory)",
		summary: "KCU116 v1.5 project with a 300 MHz constraint, an unfinished press counter, and factory simulation and Vivado checks.",
		fields: [],
	},
	{
		id: "factory-kcu116-led",
		label: "KCU116 LED pattern (Factory)",
		summary: "KCU116 v1.5 project with an unfinished walking LED pattern, the public spec and board facts, the 300 MHz constraint, and factory simulation and Vivado checks.",
		fields: [],
	},	{
		id: "factory-scu35-capture",
		label: "SCU35 burst capture (Factory)",
		summary: "SCU35 demo project with a port-only stream_capture skeleton, the task, board constraints, public checks, and a factory workflow through simulation, synthesis and implementation.",
		fields: [],
	},
	{
		id: "factory-stream-counter",
		label: "Stream counter (Factory)",
		summary: "Baseline 4-bit counter to change so it counts accepted transfers, with public checks and the factory workflow through simulation, SCU35 synthesis and implementation.",
		fields: [],
	},

];

// Factory examples that apply as a copy of a repository folder. Each lists its public files explicitly,
// excluding run outputs, judges and evaluators. A [from, to] pair copies from another repository path.
type ExampleFile = string | readonly [from: string, to: string];
const EXAMPLE_STARTERS: Partial<Record<StarterId, { dir: string; files: readonly ExampleFile[] }>> = {
	"factory-kcu116-press": {
		dir: "examples/factory/kcu116-press-counter-dev",
		files: [
			"TASK.md", "project.json", "workflow.json", "factory/goal.json",
			"rtl/press_counter.sv", "board/top.sv", "board/board.xdc", "checks/build.tcl",
			"checks/board_tb.sv", "checks/press_tb.sv", "checks/portable-hdl.mjs",
			"checks/simulate.mjs", "checks/implementation.mjs",
		],
	},
	"factory-scu35-capture": {
		dir: "examples/factory/scu35-capture-starter",
		files: [
			"TASK.md", "project.json", "workflow.json", "factory/goal.json",
			"rtl/stream_capture.sv", "rtl/stream_counter.sv", "scu35/top.sv", "scu35/scu35.xdc",
			"checks/build.tcl", "checks/synth.tcl", "checks/board_tb.sv", "checks/capture_tb.sv",
			"checks/simulate.mjs", "checks/synthesis.mjs", "checks/implementation.mjs",
		],
	},
	"factory-stream-counter": {
		dir: "examples/factory/stream-counter-starter",
		files: [
			"TASK.md", "project.json", "workflow.json", "factory/goal.json",
			"rtl/stream_counter.sv", "scu35/top.sv", "scu35/scu35.xdc",
			"checks/build.tcl", "checks/synth.tcl", "checks/contract_tb.sv", "checks/worker_tb.sv",
			"checks/portable-hdl.mjs", "checks/run.mjs", "checks/stimulus.mjs",
			"checks/synthesis.mjs", "checks/implementation.mjs",
		],
	},
	"factory-kcu116-led": {
		dir: "examples/factory/kcu116-led-pattern",
		files: [
			"README.md", "TASK.md", "project.json", "workflow.json", "factory/goal.json",
			"spec/SPEC.md", "spec/board-facts.json",
			"rtl/led_pattern.sv", "board/top.sv", "board/board.xdc", "checks/build.tcl",
			"checks/board_tb.sv", "checks/led_tb.sv", "checks/portable-hdl.mjs", "checks/synth.tcl", "checks/synthesis.mjs",
			"checks/simulate.mjs", "checks/implementation.mjs",
		],
	},
};

export function listStarters(): StarterInfo[] {
	return STARTERS;
}

export function isStarterId(value: string): value is StarterId {
	return STARTERS.some((s) => s.id === value);
}

async function resolveTargetPath(folder: string, relPath: string): Promise<string> {
	const rootReal = await realpath(folder);
	const resolved = path.resolve(rootReal, relPath);
	const rel = path.relative(rootReal, resolved);
	if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
		throw new Error(`Path "${relPath}" is outside the project folder.`);
	}
	return resolved;
}

async function fileExists(targetPath: string): Promise<boolean> {
	try {
		await lstat(targetPath);
		return true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
		throw error;
	}
}

export async function applyStarter(
	folder: string,
	starter: StarterId,
	answers: Record<string, string> = {},
	options: { dryRun?: boolean; root?: string } = {},
): Promise<ApplyStarterResult> {
	const dryRun = Boolean(options.dryRun);
	let planned: PlannedFile[];

	switch (starter) {
		case "vivado-new":
			planned = buildVivadoNew(answers);
			break;
		case "vivado-existing": {
			const det = await detectStarter(folder);
			planned = buildVivadoExisting(answers, det.detected);
			break;
		}
		case "vivado-bd-ref": {
			const det = await detectStarter(folder);
			planned = buildVivadoBdRef(det.detected);
			break;
		}
		case "vitis-hls-new":
			planned = buildVitisHlsNew(answers);
			break;
		case "vitis-app":
			planned = buildVitisApp(answers);
			break;
		case "git-hdl-repo": {
			const det = await detectStarter(folder);
			planned = buildGitHdlRepo(answers, det.detected);
			break;
		}
		case "factory-project":
			planned = buildFactoryProject(answers);
			break;
		default: {
			const example = EXAMPLE_STARTERS[starter];
			if (!example) throw new Error(`Unknown starter "${starter}".`);
			const root = options.root ?? fileURLToPath(new URL("../../", import.meta.url));
			planned = await Promise.all(example.files.map(async entry => {
				const [from, to] = typeof entry === "string" ? [entry, entry] : entry;
				const source = typeof entry === "string" ? path.join(root, example.dir, from) : path.join(root, from);
				return { path: to, content: await readFile(source, "utf8") };
			}));
		}
	}

	const files: StarterFileEntry[] = [];
	for (const entry of planned) {
		const target = await resolveTargetPath(folder, entry.path);
		const exists = await fileExists(target);
		if (dryRun) {
			files.push({ path: entry.path, status: exists ? "exists" : "create" });
			continue;
		}
		if (exists) {
			files.push({ path: entry.path, status: "skipped" });
			continue;
		}
		await mkdir(path.dirname(target), { recursive: true });
		try {
			await writeFile(target, entry.content, { encoding: "utf8", flag: "wx" });
			files.push({ path: entry.path, status: "written" });
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "EEXIST") {
				files.push({ path: entry.path, status: "skipped" });
			} else {
				throw error;
			}
		}
	}

	return { starter, dryRun, files };
}
