import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Workflow, WorkflowStarter } from "./shared/api.ts";
import { validateWorkflow } from "./workflow.ts";

const reproduceThenFix: Workflow = {
	id: "debug-reproduce-fix",
	name: "Debug: reproduce, then fix",
	description: "Prove the existing SystemVerilog failure, localize it, make one repair, and pass the reproducer plus regression.",
	task: "Describe the observed RTL failure and the expected behavior. Adjust the file variables before running.",
	vars: {
		design: "rtl/design.sv",
		reproducer: "sim/tb_debug.sv",
		regression: "sim/tb_regression.sv",
	},
	steps: [
		{
			id: "reproducer", type: "agent", agent: "testbench", name: "Write a directed reproducer",
			protect: ["{design}"], maxSeconds: 300,
			tools: ["read_file", "tb_skeleton", "tb_checks", "run_sim", "calc_numbers"],
			task: "THIS STEP IS REPRODUCTION ONLY. Do not repair or rewrite {design}, even when the overall request asks for a repair. Use tb_skeleton and tb_checks as the only mutation tools in this step.\n\nOverall issue and expected behavior:\n{task}\n\nRead {design}. Create only the directed SystemVerilog reproducer {reproducer} under sim/. The reproducer must express the expected behavior and fail on the current RTL. Keep the stimulus narrow and generate a VCD around the first failure. Drive inputs before the active edge and check outputs after it. During reset checks, drive enables such as valid low; do not accidentally accept another transaction between reset and the reset-value check. Stop after confirming that failure; design repair belongs to the later repair step.",
		},
		{ id: "build-reproducer", type: "command", name: "Compile the reproducer", command: ["iverilog", "-g2012", "-o", ".build/debug-reproducer.out", "{design}", "{reproducer}"], onFail: { goTo: "reproducer", maxRounds: 3 } },
		{ id: "prove-failure", type: "command", name: "Prove the original RTL fails", command: ["vvp", ".build/debug-reproducer.out"], expectFailure: true, onFail: { goTo: "reproducer", maxRounds: 3 } },
		{
			id: "repair", type: "agent", agent: "fpga", name: "Localize and repair one cause", skills: ["debugging"], protect: ["{reproducer}", "{regression}"], maxSeconds: 360,
			tools: ["read_file", "replace_lines", "write_file", "compile", "run_sim", "repo_map", "trace_drivers", "wave_signals", "wave_find", "wave_window", "wave_diff", "calc_fixed", "calc_sizing", "use_skill"],
			task: "{task}\n\nThe directed reproducer {reproducer} has failed on the original {design}. Find the first wrong output and cycle. Before reading each upstream waveform stage, state its expected value and timing. Use a compact wave_window and trace_drivers; read cited RTL around parser limits. Make one coherent repair to {design}. Do not edit the reproducer or regression test. The overall request above is the specification: if the reproducer contradicts it, trust the request, make the smallest edit that meets it, and say that the reproducer looks wrong instead of contorting the RTL to satisfy it.",
		},
		{ id: "build-fixed", type: "command", name: "Compile the repaired design", command: ["iverilog", "-g2012", "-o", ".build/debug-fixed.out", "{design}", "{reproducer}"], onFail: { goTo: "repair", maxRounds: 3 } },
		{ id: "verify-fixed", type: "command", name: "Pass the original reproducer", command: ["vvp", ".build/debug-fixed.out"], onFail: { goTo: "repair", maxRounds: 3 } },
		{ id: "build-regression", type: "command", name: "Compile the regression", command: ["iverilog", "-g2012", "-o", ".build/debug-regression.out", "{design}", "{regression}"], onFail: { goTo: "repair", maxRounds: 3 } },
		{ id: "regression", type: "command", name: "Pass the regression", command: ["vvp", ".build/debug-regression.out"], onFail: { goTo: "repair", maxRounds: 3 } },
		{ id: "vivado", type: "command", name: "Optional Vivado build", projectCommand: "vivado_synth", enabled: false },
	],
};

const wrongOrZero: Workflow = {
	id: "debug-output-wrong-zero",
	name: "Debug: output wrong or zero",
	description: "Confirm a software register sequence, reproduce the system failure, trace the first bad RTL stage, then verify repair and regression.",
	task: "Describe the wrong or zero output, name the software source or sequence file, and state a rough expected range when known.",
	vars: {
		design: "rtl/design.sv",
		sequence: "sim/debug-register-sequence.txt",
		systemReproduce: "system_reproduce",
		regressionCommand: "regression",
	},
	steps: [
		{
			id: "sequence", type: "agent", agent: "fpga", name: "Extract and review the register sequence", pause: true, protect: ["{design}"], maxSeconds: 180,
			tools: ["read_file", "write_file", "repo_map"],
			task: "{task}\n\nRead only the explicitly named CSV/text sequence or named software sources. Write the ordered address/value candidates with source locations to {sequence}. Preserve exact order. Mark ambiguity instead of guessing. Stop for the user to confirm or edit this sequence before any stimulus or RTL change.",
		},
		{ id: "prove-system-failure", type: "command", name: "Prove the system reproduction fails", projectCommand: "{systemReproduce}", expectFailure: true, onFail: { goTo: "sequence", maxRounds: 2 } },
		{
			id: "localize", type: "agent", agent: "fpga", name: "Walk backward to the first bad stage", skills: ["debugging"], protect: ["{sequence}"], maxSeconds: 300,
			tools: ["read_file", "replace_lines", "write_file", "repo_map", "trace_drivers", "wave_signals", "wave_find", "wave_window", "wave_diff", "calc_fixed", "calc_sizing", "ip_search", "ip_pins", "ip_params", "use_skill"],
			task: "{task}\n\nThe confirmed sequence is {sequence} and the system reproduction has failed. Check the requested nonzero/range condition. Starting at the wrong output, predict each upstream stage at the failing time, inspect only a compact waveform window, and trace drivers until the first bad stage. Make one coherent RTL repair and preserve the confirmed sequence.",
		},
		{ id: "verify-system", type: "command", name: "Pass the system reproduction", projectCommand: "{systemReproduce}", onFail: { goTo: "localize", maxRounds: 3 } },
		{ id: "regression", type: "command", name: "Pass existing regressions", projectCommand: "{regressionCommand}", onFail: { goTo: "localize", maxRounds: 3 } },
		{
			id: "board-diagnose", type: "agent", agent: "fpga", name: "Optional board-side diagnosis", enabled: false, skills: ["debugging", "block-design-address-map", "vivado-batch"], maxSeconds: 240,
			tools: ["read_file", "repo_map", "trace_drivers", "ip_search", "ip_pins", "ip_params", "use_skill"],
			task: "Simulation passes but the board output is still wrong. Check synthesis evidence, block-design addresses, changed IP pins, clocks and resets. Propose stage-boundary MARK_DEBUG attributes only as normal reviewed edits and do not claim probe availability without a rebuilt netlist or log evidence.",
		},
	],
};

const STARTERS: WorkflowStarter[] = [
	{ id: "debug-reproduce-fix", name: reproduceThenFix.name, description: reproduceThenFix.description!, workflow: reproduceThenFix },
	{ id: "debug-output-wrong-zero", name: wrongOrZero.name, description: wrongOrZero.description!, workflow: wrongOrZero },
];

export function listWorkflowStarters(): WorkflowStarter[] {
	return structuredClone(STARTERS);
}

export async function addWorkflowStarter(starterId: string, userWorkflowsDir: string, existing: readonly Workflow[]): Promise<Workflow> {
	const starter = STARTERS.find((item) => item.id === starterId);
	if (!starter) throw new Error(`Unknown workflow starter "${starterId}".`);
	const prior = existing.find((workflow) => workflow.starterId === starterId);
	if (prior) return { ...structuredClone(prior), group: "yours" };
	const ids = new Set(existing.map((workflow) => workflow.id));
	let id = starter.workflow.id;
	for (let suffix = 2; ids.has(id); suffix++) id = `${starter.workflow.id}-${suffix}`;
	const workflow: Workflow = { ...structuredClone(starter.workflow), id, starterId };
	const problems = validateWorkflow(workflow);
	if (problems.length) throw new Error(`Invalid workflow starter ${starterId}: ${problems.join(" ")}`);
	await mkdir(userWorkflowsDir, { recursive: true });
	await writeFile(path.join(userWorkflowsDir, `${id}.json`), `${JSON.stringify(workflow, null, "\t")}\n`);
	return { ...workflow, group: "yours" };
}
