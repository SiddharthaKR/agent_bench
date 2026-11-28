import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { projectFile } from "./wave/vcd.ts";

const commands: Record<string, [string, string]> = {
	bd_image: ["Export block design SVG", "write_bd_layout -force -format svg bd.svg"],
	bd_tcl: ["Export block design Tcl", "file mkdir bd\nwrite_bd_tcl -force bd/design_1.tcl"],
	validate_bd: ["Validate block design", "validate_bd_design"],
	report_util: ["Report utilization", "open_run synth_1\nreport_utilization -file utilization.rpt"],
	report_timing: ["Report timing", "open_run impl_1\nreport_timing_summary -file timing.rpt"],
	xsa: ["Export hardware platform", "open_run impl_1\nwrite_hw_platform -fixed -include_bit -force design_1.xsa"],
	hls_csim: ["Simulate HLS design", "csim_design"],
	hls_csynth: ["Synthesize HLS design", "csynth_design"],
};
export const templates = Object.entries(commands).map(([name, [label]]) => ({
	name, label, run: (name.startsWith("hls_") ? "vitis_hls -f " : "vivado -mode batch -source ") + "scripts/agentbench/" + name + ".tcl",
}));
export async function installPreset(folder: string, name: string) {
	const preset = templates.find(p => p.name === name);
	if (!preset) throw Error("Unknown command preset.");
	const hls = name.startsWith("hls_"), bd = name.startsWith("bd_") || name === "validate_bd";
	const script = ["# " + preset.label + ".", "# Edit the project path and " + (hls ? "solution name." : bd ? "block design name." : "run name below."),
	hls ? "set project my_hls_project" : "set project design.xpr", ...(bd ? ["set bd_name design_1"] : []),
	...(hls ? ["set solution solution1"] : []), "open_project $project", ...(bd ? ["open_bd_design [get_files ${bd_name}.bd]"] : []),
	...(hls ? ["open_solution $solution"] : []), commands[name]![1], "exit", ""].join("\n");
	for (const rel of ["scripts", "scripts/agentbench"]) {
		try { await mkdir(path.join(folder, rel)); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
		await projectFile(folder, rel);
	}
	try { await writeFile(path.join(folder, "scripts/agentbench", name + ".tcl"), script, { flag: "wx" }); }
	catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
}

