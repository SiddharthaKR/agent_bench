import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { Analysis } from "./board-facts.ts";
import type { DesignPlan } from "./plan.ts";
import { runFactCheck, type DividerContract, type FactContract, type ResetContract, type Tools } from "./fact-check.mjs";

/**
 * Fact checks (A3 open hook). They need no generated testbench: the harness derives a contract from approved board facts, the
 * declared requirements and the plan, and a frozen driver judges the design against it. Validation mirrors the A3 sim checkers:
 * the evaluator's control must pass and every wrong variant that violates the check must fail, so a check that always passes
 * (or always fails) cannot be frozen.
 */

const toSeconds = { s: 1, ms: 1e-3, us: 1e-6, ns: 1e-9 } as const;
export interface FactDerivation { contracts: FactContract[]; skipped: { check: string; reason: string }[] }

/** Contracts for the named checks the harness knows. A check it cannot derive is reported as skipped and stays a placeholder. */
export function deriveFactChecks(plan: DesignPlan, analysis: Analysis): FactDerivation {
	const contracts: FactContract[] = [];
	const skipped: FactDerivation["skipped"] = [];
	const doc = analysis.parsed!.doc;
	const target = analysis.target!;
	const topInstances = plan.instances.filter(i => i.parent === plan.top);
	for (const c of doc.checks) {
		if (c.name === "divider_rate") {
			const rates: DividerContract["rates"] = [];
			let why = "";
			for (const rate of doc.rates) {
				const clock = doc.clocks.find(x => x.name === rate.clock);
				const periodNs = clock?.periodFact ? target.clockPeriodsNs[clock.periodFact] : clock?.periodNs ?? (clock?.frequencyHz ? 1e9 / clock.frequencyHz : undefined);
				if (periodNs === undefined) { why = `rate ${rate.name} has no clock period from approved facts`; break; }
				const withParams = topInstances.filter(i => i.params && Object.keys(i.params).length);
				const named = withParams.filter(i => Object.values(i.params!).some(v => Number(v) === rate.divider));
				const pick = withParams.length === 1 ? withParams[0] : named.length === 1 ? named[0] : undefined;
				if (!pick) { why = `rate ${rate.name}: the plan does not name exactly one instance under ${plan.top} that carries the divider parameter`; break; }
				const key = Object.keys(pick.params!).find(k => Number(pick.params![k]) === rate.divider) ?? Object.keys(pick.params!)[0]!;
				rates.push({ name: rate.name, clock: rate.clock, clockPeriodNs: periodNs, expectedSeconds: rate.every.value * toSeconds[rate.every.unit as keyof typeof toSeconds], tolerance: rate.tolerance ?? 0.001, instance: pick.name, parameter: key, plannedDivider: Number(pick.params![key]) });
			}
			if (!doc.rates.length) why ||= "the requirements declare no rate";
			if (why) skipped.push({ check: c.name, reason: why }); else contracts.push({ schema: 1, check: "divider_rate", top: plan.top, sources: plan.sources.simulation, rates });
		} else if (c.name === "reset_synchronizer") {
			const clock = doc.clocks.find(x => x.source === "board") ?? doc.clocks[0];
			const resets: ResetContract["resets"] = [];
			let why = "";
			const coreReset = doc.resets.find(r => r.scope === "core");
			for (const r of doc.resets.filter(x => x.scope === "top" && x.style === "async" && x.drives)) {
				const inst = coreReset && topInstances.find(i => plan.modules.find(m => m.name === i.module)?.ports.some(p => p.name === coreReset.port && p.kind === "reset"));
				if (!coreReset || !inst) { why = `cannot find the instance under ${plan.top} that receives the core reset ${coreReset?.port ?? "(none declared)"}`; break; }
				if ((r.polarity !== "high" && r.polarity !== "low") || (coreReset.polarity !== "high" && coreReset.polarity !== "low")) { why = "reset polarity is not declared"; break; }
				resets.push({ name: r.name, port: r.port, polarity: r.polarity, stages: r.synchronizerStages ?? 2, observe: `${inst.name}.${coreReset.port}`, obsActive: coreReset.polarity });
			}
			if (!resets.length) why ||= "the requirements declare no asynchronous top-level reset that drives the core";
			if (!clock) why ||= "no clock is declared";
			if (why) skipped.push({ check: c.name, reason: why }); else contracts.push({ schema: 1, check: "reset_synchronizer", top: plan.top, sources: plan.sources.simulation, clockPorts: clock!.ports, resets });
		}
	}
	return { contracts, skipped };
}

export interface FactControlSet { control: Record<string, string>; variants: { id: string; violates: string[]; description: string; files: Record<string, string> }[] }
export interface FactVariantResult { id: string; violates: string[]; description: string; detected: boolean; problems: string[]; messages: string[] }
export interface FactReport { schema: 1; check: string; ok: boolean; control: { passed: boolean; problems: string[] }; variants: FactVariantResult[]; problems: string[] }

export async function loadFactControlSet(evaluatorDir: string, file = "top-checks.json"): Promise<FactControlSet | undefined> {
	const root = resolve(evaluatorDir);
	const path = join(root, file);
	if (!existsSync(path)) return undefined;
	const raw = JSON.parse(await readFile(path, "utf8")) as { control: { files: Record<string, string> }; variants: FactControlSet["variants"] };
	const abs = (f: string) => {
		const p = resolve(root, f);
		const rel = relative(root, p);
		if (isAbsolute(f) || rel === "" || rel.startsWith("..") || isAbsolute(rel)) throw new Error(`Control file ${f} is outside the evaluator folder.`);
		return p;
	};
	const mapped = (m: Record<string, string>) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, abs(v)]));
	return { control: mapped(raw.control.files), variants: raw.variants.map(v => ({ ...v, files: mapped(v.files) })) };
}

async function judge(files: Record<string, string>, contract: FactContract, tools?: Tools): Promise<{ ok: boolean; problems: string[]; notes: string[] }> {
	const tmp = await mkdtemp(join(tmpdir(), "factval-"));
	try {
		for (const [rel, src] of Object.entries(files)) { await mkdir(dirname(join(tmp, rel)), { recursive: true }); await copyFile(src, join(tmp, rel)); }
		return runFactCheck(contract, { cwd: tmp, tools });
	} finally { await rm(tmp, { recursive: true, force: true }); }
}

/** The control must pass, every variant tagged with this check must fail it, and variants tagged with other checks must pass it. */
export async function validateFactCheck(contract: FactContract, set: FactControlSet, tools?: Tools): Promise<FactReport> {
	const problems: string[] = [];
	const c = await judge(set.control, contract, tools);
	if (!c.ok) for (const p of c.problems) problems.push(`control: ${p}`);
	const variants: FactVariantResult[] = [];
	for (const v of set.variants) {
		const r = await judge({ ...set.control, ...v.files }, contract, tools);
		const shouldFail = v.violates.includes(contract.check);
		const vp: string[] = [];
		if (shouldFail && r.ok) vp.push(`NOT DETECTED: ${contract.check} passed variant ${v.id} (${v.description}).`);
		if (!shouldFail && !r.ok) vp.push(`FALSE ALARM: ${contract.check} failed variant ${v.id}, which does not violate it: ${r.problems[0]}`);
		variants.push({ id: v.id, violates: v.violates, description: v.description, detected: !r.ok, problems: vp, messages: r.problems });
		for (const p of vp) problems.push(`variant ${v.id}: ${p}`);
	}
	const wrong = set.variants.filter(v => v.violates.includes(contract.check)).length;
	if (wrong < 1) problems.push(`coverage: ${contract.check} has no wrong variant in the evaluator set.`);
	return { schema: 1, check: contract.check, ok: problems.length === 0, control: { passed: c.ok, problems: c.problems }, variants, problems };
}

export function renderFactReport(r: FactReport): string {
	const lines = [`Fact check ${r.check}: ${r.ok ? "VALIDATED" : "REJECTED"}`, `  control: ${r.control.passed ? "passed" : "FAILED"}`];
	for (const v of r.variants) lines.push(`  variant ${v.id.padEnd(18)} violates ${v.violates.join(",").padEnd(20)} ${v.detected ? "rejected" : "passed"}${v.problems.length ? "  <-- " + v.problems[0] : ""}`);
	if (r.problems.length) { lines.push("Problems:"); for (const p of r.problems) lines.push(`  - ${p}`); }
	return lines.join("\n");
}
