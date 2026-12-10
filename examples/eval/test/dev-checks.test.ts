import { describe, it, expect } from "vitest";
import { existsSync, readdirSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { devChecks, hasIverilog, replay, runBench, summarize } from "../scripts/e2_devcheck_replay.ts";

// E2 development controls: stronger public checks derived from each task's public text (examples/eval/dev-checks/v1).
// Per check: the original defect fails; the reference-fixed design (applied offline from the held-out reference edits,
// only to confirm that a known-good design passes) passes; deliberate unrelated regressions fail the new check.
// `frozenPasses` records whether the same mutant slips past the frozen R6.2 public reproducer (the gap this closes).
const root = path.resolve(".");
const fixtures = path.join(root, "examples/eval/fixtures/rtl-debug");
const tasks = path.join(root, "examples/eval/tasks/rtl-debug");
const version = "v1";
const iverilog = hasIverilog();

const mutants: Record<string, Record<string, boolean>> = {
	"d2-reset-load": { full_gated_on_en: true, load_clears_full: true },
	"d2-vr-capture": { accept_only_when_empty: true, data_overwritten_when_stalled: true, ready_ignores_full: true },
	"d2-fsm-lock": { one_does_not_restart: true, open_delayed_register: false, progress_lost_when_disabled: false },
	"d2-reset-pipe": { out_stage_not_reset: true, reset_but_late_output: false, reset_stage1_only: false },
	"d2-edge-rise": { rise_delayed_a_cycle: false, rise_without_reset_prev: true },
};

type Edits = [string, string, string?][];
async function referenceDesign(task: string, module: string) {
	const edits = JSON.parse(await readFile(path.join(tasks, task, "check/reference/edits.json"), "utf8")) as Edits;
	let design = (await readFile(path.join(fixtures, "rtl", module + ".sv"), "utf8")).replaceAll("\r\n", "\n");
	for (const [before, after, all] of edits) {
		expect(design).toContain(before);
		design = all === "all" ? design.replaceAll(before, () => after) : design.replace(before, () => after);
	}
	const folder = await mkdtemp(path.join(os.tmpdir(), "devref-"));
	const file = path.join(folder, module + ".sv");
	await writeFile(file, design);
	return file;
}

describe.skipIf(!iverilog)("E2 dev-checks v1", () => {
	const checks = devChecks(root, version);
	it("covers the false-pass clusters", () => {
		expect(checks.map((c) => c.task)).toEqual(Object.keys(mutants).sort());
		for (const c of checks) expect(existsSync(path.join(root, "examples/eval/dev-checks", version, "README.md"))).toBe(true);
	});
	for (const c of checks) {
		describe(c.task, () => {
			const design = path.join(fixtures, "rtl", c.module + ".sv");
			const frozen = path.join(fixtures, "checks", c.module + ".sv");
			it("fails the original defect with numbered mismatch rows", () => {
				const r = runBench(design, c.bench, true);
				expect(r.outcome).toBe("fail");
				const rows = r.text.split(/\r?\n/).filter((l) => /^cycle \d+: \w+ expected \S+, got \S+/.test(l));
				expect(rows.length).toBeGreaterThanOrEqual(3);
			});
			it("passes the reference-fixed design (and the frozen public check does too)", async () => {
				const ref = await referenceDesign(c.task, c.module);
				const r = runBench(ref, c.bench, true);
				expect(r.outcome, r.text).toBe("pass");
				expect(runBench(ref, frozen).outcome).toBe("pass");
			});
			it("lists a mutant file for every declared mutant and nothing else", () => {
				const files = readdirSync(path.join(path.dirname(c.bench), "mutants")).map((f) => f.replace(/\.sv$/, "")).sort();
				expect(files).toEqual(Object.keys(mutants[c.task]!).sort());
			});
			for (const [name, frozenPasses] of Object.entries(mutants[c.task] ?? {})) {
				it(`rejects mutant ${name} (frozen public check ${frozenPasses ? "passes" : "fails"} it)`, () => {
					const file = path.join(path.dirname(c.bench), "mutants", name + ".sv");
					const r = runBench(file, c.bench, true);
					expect(r.outcome, r.text).toBe("fail");
					expect(r.text).toMatch(/cycle \d+: \w+ expected/);
					expect(runBench(file, frozen).outcome === "pass").toBe(frozenPasses);
				});
			}
		});
	}
	it("keeps the mismatch output bounded", () => {
		const c = checks.find((x) => x.task === "d2-reset-load")!;
		const r = runBench(path.join(fixtures, "rtl", c.module + ".sv"), c.bench);
		expect(r.text.split(/\r?\n/).filter((l) => l.startsWith("cycle ")).length).toBeLessThanOrEqual(12);
	});
});

// Local evidence only: the R6.2 sweep is git-ignored and may be absent.
const sweep = path.join(root, "runs/r6-20261210");
describe.skipIf(!iverilog || !existsSync(sweep))("E2 dev-checks v1 replay over the R6.2 deliveries", () => {
	it("never rejects a judge-passing delivery and misses no public-pass judge-fail delivery", () => {
		const s = summarize(replay(root, sweep, version));
		expect(s.trials).toBeGreaterThan(0);
		expect(s.judgePassWronglyRejected).toBe(0);
		expect(s.falsePassesMissed).toBe(0);
		expect(s.falsePassesCaught).toBe(s.frozenPublicPassJudgeFail);
	}, 180000);
});

