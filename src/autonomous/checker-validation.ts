import { readFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { evaluateOutput, runBench, staticGuards, resolveIcarus, type OutputVerdict } from "./checker-contract.mjs";
import { sha256 } from "./clean-start.ts";
import { cocotbStaticGuards, judgeCocotbRun, runCocotbBench } from "./cocotb-backend.ts";

/**
 * Checker validation (A3). A generated public checker is accepted only when it passes an isolated known-good control
 * and fails every wrong variant, each tagged with the requirement it violates. Control and variants are evaluator-side
 * material: they live outside run workspaces and the solver never sees them.
 */

export interface CheckerContract {
	schema: 1;
	gate: string;
	/** Workspace-relative bench file and its top module. */
	bench: string;
	top: string;
	/** Workspace-relative design files the bench is run against. */
	sources: string[];
	requirements: string[];
	minChecks: number;
	minCycles: number;
	minPerRequirement: number;
	timeoutSec: number;
	/** Public checker language. Absent means SystemVerilog, the default; "cocotb" is the opt-in Python backend (A3.1). */
	language?: "sv" | "cocotb";
}
export interface VariantSpec { id: string; violates: string[]; description: string; files: string[] }
export interface ControlSet { control: { files: string[] }; variants: VariantSpec[] }

export interface VariantResult {
	id: string; violates: string[]; description: string;
	compiled: boolean;
	/** The checker rejected this variant. */
	detected: boolean;
	/** Requirements whose own check printed FAIL for this variant. */
	caughtBy: string[];
	/** At least one violated requirement was caught by its own check. */
	coversViolated: boolean;
	problems: string[];
}
export interface ControlResult { compiled: boolean; passed: boolean; problems: string[]; checks: number; cycles: number; perRequirement: OutputVerdict["perRequirement"] }
export interface CoverageRow { requirement: string; variants: string[]; caught: string[] }
export interface ValidationReport {
	schema: 1;
	ok: boolean;
	gate: string;
	benchSha256: string;
	staticProblems: string[];
	control: ControlResult;
	variants: VariantResult[];
	coverage: CoverageRow[];
	/** Every reason the checker is rejected, in the order they were found. */
	problems: string[];
	tools: { iverilog: string; vvp: string };
}

const MIN_VARIANTS_PER_REQUIREMENT = 2;

/** A cocotb test that raised is a failure even when its CHECK lines look clean. */
function withTests(v: OutputVerdict, r: { compiled: boolean; tests?: { name: string; passed: boolean; message?: string }[] }): OutputVerdict {
	const bad = (r.tests ?? []).filter(t => !t.passed);
	if (!bad.length) return v;
	return { ...v, ok: false, problems: [...v.problems, ...bad.map(t => `cocotb test ${t.name} raised before it finished: ${t.message}`)] };
}

/** Read variants.json and make its file lists absolute. Files must stay inside the evaluator folder. */
export async function loadControlSet(evaluatorDir: string, file = "variants.json"): Promise<ControlSet> {
	const root = resolve(evaluatorDir);
	const raw = JSON.parse(await readFile(join(root, file), "utf8")) as ControlSet;
	const abs = (f: string) => {
		const p = resolve(root, f);
		const rel = relative(root, p);
		if (isAbsolute(f) || rel === "" || rel.startsWith("..") || isAbsolute(rel)) throw new Error(`Control file ${f} is outside the evaluator folder.`);
		return p;
	};
	return { control: { files: raw.control.files.map(abs) }, variants: raw.variants.map(v => ({ ...v, files: v.files.map(abs) })) };
}

/**
 * Validate one checker. `benchFile` is read from wherever the harness holds it; the control and variants replace the
 * contract's workspace sources, so the solver's RTL is never involved and nothing is written to a workspace.
 */
export async function validateChecker(input: { benchFile: string; contract: CheckerContract; set: ControlSet; tools?: { iverilog: string; vvp: string } }): Promise<ValidationReport> {
	const { contract, set } = input;
	const tools = input.tools ?? resolveIcarus();
	const source = await readFile(input.benchFile, "utf8");
	const cwd = dirname(resolve(input.benchFile));
	const problems: string[] = [];
	const cocotb = contract.language === "cocotb";
	const staticProblems = cocotb ? cocotbStaticGuards(source, contract) : staticGuards(source, contract);
	for (const p of staticProblems) problems.push(`static: ${p}`);
	const rules = { requirements: contract.requirements, minChecks: contract.minChecks, minCycles: contract.minCycles, minPerRequirement: contract.minPerRequirement };
	const run = async (files: string[]) => {
		if (!cocotb) return runBench({ bench: resolve(input.benchFile), top: contract.top, sources: files, cwd, timeoutSec: contract.timeoutSec, tools });
		const r = await runCocotbBench({ benchSource: source, sources: files, top: contract.top, timeoutSec: contract.timeoutSec });
		return { compiled: r.compiled, output: r.compiled ? r.output : r.diagnostics, exitCode: r.exitCode, timedOut: r.timedOut, timeoutSec: r.timeoutSec, tests: r.tests };
	};
	const judge = (r: Awaited<ReturnType<typeof run>>) => evaluateOutput(r.output, rules, r);

	const c = await run(set.control.files);
	const cv = c.compiled ? withTests(judge(c), c) : undefined;
	const control: ControlResult = {
		compiled: c.compiled, passed: !!cv?.ok,
		problems: cv ? cv.problems : [`The bench does not compile against the control: ${c.output.split(/\r?\n/).find(l => /error|syntax/i.test(l))?.slice(0, 200) ?? c.output.slice(0, 200)}`],
		checks: cv?.checks ?? 0, cycles: cv?.cycles ?? 0, perRequirement: cv?.perRequirement ?? {},
	};
	if (!control.passed) for (const p of control.problems) problems.push(`control: ${p}`);

	const variants: VariantResult[] = [];
	for (const v of set.variants) {
		const r = await run(v.files);
		if (!r.compiled) {
			variants.push({ id: v.id, violates: v.violates, description: v.description, compiled: false, detected: false, caughtBy: [], coversViolated: false, problems: ["The bench does not compile against this variant, so it proves nothing."] });
			problems.push(`variant ${v.id}: the bench does not compile against it, so it proves nothing.`);
			continue;
		}
		const e = withTests(judge(r), r);
		const caughtBy = Object.entries(e.perRequirement).filter(([, x]) => x.fail > 0).map(([id]) => id);
		const detected = !e.ok;
		const coversViolated = v.violates.some(id => caughtBy.includes(id));
		const vp: string[] = [];
		if (!detected) vp.push(`NOT DETECTED: the checker passed this wrong design that violates ${v.violates.join(", ")} (${v.description}).`);
		else if (!coversViolated) vp.push(`Detected, but not by the check for ${v.violates.join(", ")}: only ${caughtBy.join(", ") || "end-marker or count rules"} failed. The requirement's own check does not cover this defect.`);
		variants.push({ id: v.id, violates: v.violates, description: v.description, compiled: true, detected, caughtBy, coversViolated, problems: vp });
		for (const p of vp) problems.push(`variant ${v.id}: ${p}`);
	}

	const coverage: CoverageRow[] = contract.requirements.map(id => {
		const tagged = variants.filter(v => v.violates.includes(id));
		return { requirement: id, variants: tagged.map(v => v.id), caught: tagged.filter(v => v.caughtBy.includes(id)).map(v => v.id) };
	});
	for (const row of coverage) if (row.variants.length < MIN_VARIANTS_PER_REQUIREMENT) problems.push(`coverage: requirement ${row.requirement} has ${row.variants.length} wrong variants; at least ${MIN_VARIANTS_PER_REQUIREMENT} are required.`);
	return { schema: 1, ok: problems.length === 0, gate: contract.gate, benchSha256: sha256(source), staticProblems, control, variants, coverage, problems, tools };
}

export function renderValidation(r: ValidationReport): string {
	const lines = [`Checker ${r.gate} (bench ${r.benchSha256.slice(0, 12)}): ${r.ok ? "VALIDATED" : "REJECTED"}`];
	lines.push(`  control: ${r.control.compiled ? (r.control.passed ? `passed (${r.control.checks} checks, ${r.control.cycles} cycles)` : "FAILED") : "did not compile"}`);
	for (const v of r.variants) lines.push(`  variant ${v.id.padEnd(22)} violates ${v.violates.join(",").padEnd(22)} ${v.detected ? "rejected" : "NOT DETECTED"}; caught by ${v.caughtBy.join(", ") || "nothing"}${v.coversViolated ? "" : "  [own check did not fire]"}`);
	for (const c of r.coverage) lines.push(`  requirement ${c.requirement.padEnd(24)} ${c.caught.length}/${c.variants.length} variants caught by its own check`);
	if (r.problems.length) { lines.push("Problems:"); for (const p of r.problems) lines.push(`  - ${p}`); }
	return lines.join("\n");
}
