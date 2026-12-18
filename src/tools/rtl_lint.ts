import type { Exec, ToolSpec } from "../types.ts";
import type { QualityCommands } from "../shared/api.ts";
import { resolveInWorkspace } from "./paths.ts";
import { qualityReport } from "./quality.ts";

export type LintChoice = "verilator" | "builtin";

/**
 * REL3-H lint: lint only, shared by the FPGA Agent tool and the Factory's harness lint step.
 * The command comes from trusted configuration (commands.lint), never from the model or the request.
 * No compile, simulation or synthesis runs, and nothing is written.
 */
export async function runRtlLint(workspace: string, exec: Exec, commands: QualityCommands | undefined, fileList: string, choice: LintChoice): Promise<{ ok: boolean; text: string; files: string[] }> {
	const files: string[] = [];
	for (const raw of fileList.split(/[\s,]+/).filter(Boolean)) {
		const resolved = resolveInWorkspace(workspace, raw);
		if (!resolved.ok) return { ok: false, text: resolved.text, files: [] };
		files.push(resolved.rel);
	}
	if (!files.length) return { ok: false, text: "Give at least one RTL file.", files };
	try {
		const report = await qualityReport(files, {
			cwd: workspace,
			exec,
			commands: { compile: [], simulate: [], lint: commands?.lint ?? [], synth: [] },
			checks: choice === "builtin" ? [] : ["verilator"],
			print: () => {},
		});
		return { ok: report.pass, text: `${report.text}\nLint only: nothing was compiled, simulated, synthesized or changed. Lint does not show that the design works.`, files };
	} catch (error) {
		return { ok: false, text: `Lint could not run: ${(error as Error).message}`, files };
	}
}

export const rtlLint: ToolSpec = {
	name: "rtl_lint",
	summary: "Lint RTL files without editing, compiling, simulating or synthesizing. checks=verilator (default) runs the configured Verilator lint plus the built-in text checks; checks=builtin runs only the built-in text checks. A requested tool that cannot run is reported as unavailable.",
	args: [
		{ name: "files", type: "string", required: true, help: "project-relative RTL files, separated by spaces or commas" },
		{ name: "checks", type: "string", required: false, help: "verilator (default) or builtin" },
	],
	async run(args, ctx) {
		const choice = args.checks === undefined || args.checks === "" ? "verilator" : String(args.checks).trim().toLowerCase();
		if (choice !== "verilator" && choice !== "builtin") return { ok: false, text: "checks must be verilator or builtin." };
		const result = await runRtlLint(ctx.workspace, ctx.exec, ctx.commands as QualityCommands, String(args.files ?? ""), choice);
		if (result.files.length) ctx.recordInputs?.(result.files);
		return { ok: result.ok, text: result.text };
	},
};
