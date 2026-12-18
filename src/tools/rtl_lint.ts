import type { Exec, ToolSpec } from "../types.ts";
import type { QualityCommands } from "../shared/api.ts";
import { resolveInWorkspace } from "./paths.ts";
import { qualityReport } from "./quality.ts";
import { runVivadoLint, stageLintProject } from "../fpga/vivado-lint.ts";

export type LintChoice = "auto" | "vivado" | "verilator" | "builtin";
export const LINT_CHOICES: readonly LintChoice[] = ["auto", "vivado", "verilator", "builtin"];

/** REL3-H lint: an engine the request names. Undefined means auto. */
export function lintBackendOf(request: string): Exclude<LintChoice, "auto"> | undefined {
	if (/\bverilator\b/i.test(request)) return "verilator";
	if (/\bbuilt[-\s]?in\b/i.test(request) || /組み込み/.test(request)) return "builtin";
	if (/\bvivado\b/i.test(request)) return "vivado";
	return undefined;
}

/**
 * REL3-H lint: lint only, shared by the FPGA Agent tool and the Factory's harness lint step.
 * Verilator's command comes from trusted configuration (commands.lint); Vivado runs the harness's own lint Tcl.
 * No compile, simulation, synthesis or implementation runs, and nothing is written to the project.
 */
export async function runRtlLint(workspace: string, exec: Exec, commands: QualityCommands | undefined, fileList: string, choice: Exclude<LintChoice, "auto">, options: { vivado?: { xpr: string; top: string; root?: string }; signal?: AbortSignal } = {}): Promise<{ ok: boolean; text: string; files: string[] }> {
	const tail = "Lint only: nothing was compiled, simulated, synthesized, implemented or changed. Lint does not show that the design works.";
	if (choice === "vivado") {
		if (!options.vivado) return { ok: false, text: "Vivado lint needs a Vivado project and a design top. Nothing was run.", files: [] };
		const run = await runVivadoLint(options.vivado.root ?? workspace, options.vivado.xpr, options.vivado.top, { signal: options.signal });
		return { ok: run.status === "clean", text: `${run.text}\n${tail}`, files: [] };
	}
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
		const limited = choice === "builtin" ? "\nBuilt-in text checks only: limited coverage, no lint engine ran." : "";
		return { ok: report.pass, text: `${report.text}${limited}\n${tail}`, files };
	} catch (error) {
		return { ok: false, text: `Lint could not run: ${(error as Error).message}`, files };
	}
}

export const rtlLint: ToolSpec = {
	name: "rtl_lint",
	summary: "Lint RTL without editing, compiling, simulating, synthesizing or implementing. checks=auto (default) uses the native Vivado RTL linter (synth_design -lint) on an isolated copy of the open Vivado project, else Verilator. checks=vivado, verilator or builtin chooses an engine; a requested engine that cannot run is reported, never replaced by another.",
	args: [
		{ name: "files", type: "string", required: false, help: "project-relative RTL files for verilator or builtin, separated by spaces or commas" },
		{ name: "checks", type: "string", required: false, help: "auto (default), vivado, verilator or builtin" },
		{ name: "top", type: "string", required: false, help: "module to lint with Vivado; default: the project's top" },
	],
	async run(args, ctx) {
		const raw = args.checks === undefined || args.checks === "" ? "auto" : String(args.checks).trim().toLowerCase();
		if (!LINT_CHOICES.includes(raw as LintChoice)) return { ok: false, text: "checks must be auto, vivado, verilator or builtin." };
		let choice = raw as LintChoice;
		const fileList = String(args.files ?? "");
		let project: { xpr: string; top: string; root: string } | undefined;
		let refusal: string | undefined;
		if (choice === "auto" || choice === "vivado") {
			const { collectProjectFacts } = await import("../fpga/project-facts.ts");
			const facts = await collectProjectFacts(ctx.workspace).catch(() => undefined);
			const top = args.top ? String(args.top) : facts?.top?.name;
			if (!facts?.xpr || facts.xprCandidates.length !== 1) refusal = facts?.xprCandidates.length ? `There are ${facts.xprCandidates.length} Vivado projects here (${facts.xprCandidates.join(", ")}), so none is chosen for Vivado lint.` : "There is no Vivado project (.xpr) here, so Vivado lint has no design to read.";
			else if (!top) refusal = `${facts.xpr} names no design top. Give top to lint with Vivado.`;
			else {
				const staged = await stageLintProject(facts);
				if (staged.ok) project = { xpr: facts.xpr, top, root: staged.root };
				else refusal = staged.text;
			}
			if (choice === "auto") choice = project ? "vivado" : "verilator";
			if (choice === "vivado" && !project) return { ok: false, text: `${refusal} Nothing was run. Ask for checks=verilator or checks=builtin on named files instead; they read the files only, not the project.` };
		}
		try {
			const result = await runRtlLint(ctx.workspace, ctx.exec, ctx.commands as QualityCommands, fileList, choice as Exclude<LintChoice, "auto">, { ...(project ? { vivado: project } : {}), signal: ctx.signal });
			if (result.files.length) ctx.recordInputs?.(result.files);
			return { ok: result.ok, text: result.text };
		} finally {
			if (project) await import("node:fs/promises").then(({ rm }) => rm(project!.root, { recursive: true, force: true }));
		}
	},
};
