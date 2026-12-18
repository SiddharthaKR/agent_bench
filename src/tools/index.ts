import type { ToolSpec } from "../types.ts";
import { ipTools } from "./ip/tools.ts";
import { compile } from "./compile.ts";
import { askUser } from "./ask_user.ts";
import { readFile } from "./read_file.ts";
import { replaceLines } from "./replace_lines.ts";
import { editText } from "./edit_text.ts";
import { searchCode } from "./search_code.ts";
import { runSim } from "./run_sim.ts";
import { cocotbSim } from "./cocotb_sim.ts";
import { writeFile } from "./write_file.ts";
import { runShell } from "./run_shell.ts";
import { runPython } from "./run_python.ts";
import { vivadoBuild } from "./vivado_build.ts";
import { vivadoJob } from "./vivado_job.ts";
import { vivadoReport } from "./vivado_report.ts";
import { tbSkeleton } from "./tb_skeleton.ts";
import { tbChecks } from "./tb_checks.ts";
import { csvSummary, csvPlot } from "./csv.ts";
import { CALC_TOOLS } from "./calc.ts";

import { waveTools } from "../wave/tools.ts";
import { regmapTool } from "../regmap/generate.ts";
import { hostTools } from "./hosts/index.ts";
import { netTools } from "./net/index.ts";
import { traceDrivers } from "./trace_drivers.ts";
import { rtlLint } from "./rtl_lint.ts";

export { realExec } from "./exec.ts";
export { resolveInWorkspace } from "./paths.ts";

export const ALL_TOOLS: ToolSpec[] = [readFile, writeFile, replaceLines, editText, searchCode, runShell, runPython, vivadoBuild, vivadoJob, vivadoReport, compile, runSim, cocotbSim, askUser, tbSkeleton, tbChecks, traceDrivers, rtlLint, ...CALC_TOOLS, csvSummary, csvPlot, ...waveTools, regmapTool, ...ipTools(), ...hostTools, ...netTools];

export function pickTools(names: string[], vivadoRoot?: string): ToolSpec[] {
	const configured = vivadoRoot ? ipTools(vivadoRoot) : [];
	return names.map((name) => {
		const tool = configured.find((t) => t.name === name) ?? ALL_TOOLS.find((t) => t.name === name);
		if (!tool) throw new Error(`Unknown tool: ${name}`);
		return tool;
	});
}
