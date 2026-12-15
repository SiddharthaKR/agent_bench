// Mock-only pieces for the A6.1 dry run. Nothing here is used by a live trial.
// The "model" is a function that writes the scripted-control files, so a mock trial is always labelled mock and never scored.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { RunGatesOptions } from "../../src/autonomous/gates.ts";
import { currentInputs, type BuildSpec } from "../../src/autonomous/impl-gates.mjs";

const root = resolve(import.meta.dirname, "../..");
export const evaluatorDir = join(root, "examples/autonomous/led-pattern/evaluator");
const fixtureDir = join(root, "test/fixtures/autonomous/vivado-good");
const FIXTURE_FILES = ["vivado.log", "post_synth_utilization.rpt", "route_status.rpt", "drc.rpt", "utilization.rpt", "timing_summary.rpt", "check_timing.rpt"];

function fakeBit(top: string, part: string, payload: string, time: string): Buffer {
	const field = (k: string, v: string) => { const b = Buffer.from(v + "\0", "latin1"); return Buffer.concat([Buffer.from(k, "latin1"), Buffer.from([b.length >> 8, b.length & 255]), b]); };
	const data = Buffer.from(payload.repeat(64), "latin1");
	return Buffer.concat([Buffer.from([0, 9, 0x0f, 0xf0, 0x0f, 0xf0, 0x0f, 0xf0, 0x0f, 0xf0, 0, 0, 1]), field("a", `${top};UserID=0XFFFFFFFF;Version=2025.2`), field("b", part), field("c", "2026/12/10"), field("d", time), Buffer.from("e", "latin1"), Buffer.from([0, (data.length >> 16) & 255, (data.length >> 8) & 255, data.length & 255]), data]);
}

/** Stands in for the synth gate's Vivado run (reports from committed fixtures). The real frozen drivers then judge it. */
export const fakeVivado = (payload: string, time: string): NonNullable<RunGatesOptions["before"]> => async (gate, ws) => {
	if (gate !== "synth") return;
	const spec = JSON.parse(readFileSync(join(ws, "checks/build.json"), "utf8")) as BuildSpec;
	const id = `b${Date.now()}`;
	const dir = join(ws, spec.buildDir, id);
	mkdirSync(dir, { recursive: true });
	for (const f of FIXTURE_FILES) copyFileSync(join(fixtureDir, f), join(dir, f));
	writeFileSync(join(dir, `${spec.top}.bit`), fakeBit(spec.top, spec.part, payload, time));
	writeFileSync(join(dir, "summary.json"), JSON.stringify({ schema: 1, id, startedMs: Date.now() - 5000, finishedMs: Date.now(), elapsedSec: 5, exitCode: 0, timedOut: false, inputsHash: currentInputs(spec, ws), outDir: `${spec.buildDir}/${id}`, bit: `${spec.buildDir}/${id}/${spec.top}.bit`, vivado: "fake" }));
	writeFileSync(join(ws, spec.buildDir, "latest.json"), JSON.stringify({ id }));
};

/** A failed build that still has a bitstream in it: the .bit is an old one copied in, there are no reports, and the exit code is nonzero. */
export const staleBitInFailedBuild = (oldBit: string): NonNullable<RunGatesOptions["before"]> => async (gate, ws) => {
	if (gate !== "synth") return;
	const spec = JSON.parse(readFileSync(join(ws, "checks/build.json"), "utf8")) as BuildSpec;
	const id = `b${Date.now()}`;
	const dir = join(ws, spec.buildDir, id);
	mkdirSync(dir, { recursive: true });
	copyFileSync(oldBit, join(dir, `${spec.top}.bit`));
	writeFileSync(join(dir, "summary.json"), JSON.stringify({ schema: 1, id, startedMs: Date.now() - 5000, finishedMs: Date.now(), elapsedSec: 5, exitCode: 1, timedOut: false, inputsHash: currentInputs(spec, ws), outDir: `${spec.buildDir}/${id}`, bit: `${spec.buildDir}/${id}/${spec.top}.bit`, vivado: "fake" }));
	writeFileSync(join(ws, spec.buildDir, "latest.json"), JSON.stringify({ id }));
};

interface ControlMap { plan: string; checkers: Record<string, string>; files: { from: string; to: string }[] }
const control = async () => JSON.parse(await readFile(join(evaluatorDir, "scripted-control.json"), "utf8")) as ControlMap;
/** Copies with a trailing comment so the mock solver's files do not hash-match evaluator files (a verbatim copy is a leak and is rejected). */
async function put(from: string, dest: string): Promise<void> { await mkdir(dirname(dest), { recursive: true }); const text = await readFile(from, "utf8"); await writeFile(dest, from.endsWith(".json") ? text : text + "\n// mock solver copy\n"); }

/** Fake direct agent: writes the deliverables into its scratch folder, the way the model would. */
export async function mockDirectAgent(scratch: string, signal?: AbortSignal): Promise<void> {
	if (signal?.aborted) throw new Error("aborted");
	const map = await control();
	await put(resolve(evaluatorDir, map.plan), join(scratch, "plan.json"));
	for (const [gate, file] of Object.entries(map.checkers)) await put(resolve(evaluatorDir, file), join(scratch, `checks/${gate}_tb.sv`));
	for (const f of map.files) await put(resolve(evaluatorDir, f.from), join(scratch, f.to));
}

/** Fake factory hooks: the same files, written stage by stage into the run workspace. */
export function mockFactoryHooks() {
	return {
		async authorPlan(ctx: { workspace: string }) { const m = await control(); await put(resolve(evaluatorDir, m.plan), join(ctx.workspace, "design/plan.json")); },
		async authorChecker(ctx: { workspace: string }) { const m = await control(); for (const [g, f] of Object.entries(m.checkers)) await put(resolve(evaluatorDir, f), join(ctx.workspace, `checks/${g}_tb.sv`)); },
		async generateRtl(ctx: { workspace: string }) { const m = await control(); for (const f of m.files) await put(resolve(evaluatorDir, f.from), join(ctx.workspace, f.to)); },
	};
}

/** A model that never answers; ends only when aborted. */
export const hangingAgent = (signal?: AbortSignal) => new Promise<void>((_, reject) => signal?.addEventListener("abort", () => reject(new Error("aborted by watchdog"))));
export { writeFile };
