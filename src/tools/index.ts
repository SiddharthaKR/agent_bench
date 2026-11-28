import type { ToolSpec } from "../types.ts";
import { compile } from "./compile.ts";
import { askUser } from "./ask_user.ts";
import { readFile } from "./read_file.ts";
import { replaceLines } from "./replace_lines.ts";
import { runSim } from "./run_sim.ts";
import { writeFile } from "./write_file.ts";
import { runShell } from "./run_shell.ts";
import { tbSkeleton } from "./tb_skeleton.ts";
import { tbChecks } from "./tb_checks.ts";
import { CALC_TOOLS } from "./calc.ts";

import { waveTools } from "../wave/tools.ts";
import { regmapTool } from "../regmap/generate.ts";

export { realExec } from "./exec.ts";
export { resolveInWorkspace } from "./paths.ts";

export const ALL_TOOLS: ToolSpec[] = [readFile, writeFile, replaceLines, runShell, compile, runSim, askUser, tbSkeleton, tbChecks, ...CALC_TOOLS, ...waveTools, regmapTool];

export function pickTools(names: string[]): ToolSpec[] {
	return names.map((name) => {
		const tool = ALL_TOOLS.find((t) => t.name === name);
		if (!tool) throw new Error(`Unknown tool: ${name}`);
		return tool;
	});
}
