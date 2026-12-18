import type { ToolSpec } from "../types.ts";
import type { QualityCommands } from "../shared/api.ts";
import { resolveInWorkspace } from "./paths.ts";
import { qualityReport } from "./quality.ts";

/**
 * REL3-H lint: lint only. The command comes from trusted configuration (commands.lint), never from the model.
 * No compile, simulation or synthesis runs, and nothing is written.
 */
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
		const files: string[] = [];
		for (const raw of String(args.files ?? "").split(/[\s,]+/).filter(Boolean)) {
			const resolved = resolveInWorkspace(ctx.workspace, raw);
			if (!resolved.ok) return { ok: false, text: resolved.text };
			files.push(resolved.rel);
		}
		if (!files.length) return { ok: false, text: "Give at least one RTL file." };
		try {
			const report = await qualityReport(files, {
				cwd: ctx.workspace,
				exec: ctx.exec,
				commands: { compile: [], simulate: [], ...(ctx.commands as QualityCommands) },
				checks: choice === "builtin" ? [] : ["verilator"],
				print: () => {},
			});
			ctx.recordInputs?.(files);
			return { ok: report.pass, text: `${report.text}\nLint only: nothing was compiled, simulated, synthesized or changed. Lint does not show that the design works.` };
		} catch (error) {
			return { ok: false, text: `Lint could not run: ${(error as Error).message}` };
		}
	},
};
