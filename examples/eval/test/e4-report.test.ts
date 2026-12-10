import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { buildRecoveryReport } from "../scripts/e4_report.ts";

const arms = ["a-old", "b-new", "c-cheap"];
const task = "rec-d2-example-12345678";
const rtl = "rtl/design.sv";
const from = "2026-12-10T09:40:00.000Z";
const to = "2026-12-10T09:41:15.000Z";
let root: string;

const write = (file: string, text: string) => {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, text);
};
const json = (file: string, value: unknown) => write(file, JSON.stringify(value));

beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "e4-report-")); });
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

function setUp() {
	const fixtureRoot = path.join(root, "fixtures");
	const tasksRoot = path.join(root, "tasks");
	const out = path.join(root, "out");
	const keys = arms.flatMap(arm => [1, 2].map(repeat => `${arm}-r${repeat}/${task}`));
	const manifest = { project: "rtl-recovery", repeats: 2, seconds: 75, tasks: [task], arms: arms.map(name => ({ name })), schedule: keys, endedAt: to };
	json(path.join(out, "manifest.json"), manifest);
	json(path.join(tasksRoot, task, "task.json"), { files: [rtl] });
	write(path.join(fixtureRoot, rtl), "assign y = 1'b0;\n");

	const trialDir = (arm: string, repeat: number) =>
		path.join(out, `${arm}-r${repeat}`, task, arm === "c-cheap" ? "rtl-recovery" : "rtl-debug", task);
	for (const key of keys) {
		const [run] = key.split("/");
		const repeat = Number(run!.at(-1));
		const arm = run!.slice(0, -3);
		const dir = trialDir(arm, repeat);
		const pass = arm !== "b-new" || repeat === 2;
		json(path.join(out, key, "DONE"), { exit: 0, startedAt: from, endedAt: to, wallSeconds: 75 });
		json(path.join(dir, "result.json"), {
			pass, verified: pass, verdict: pass ? "PASS" : "FAIL", status: pass ? "verified" : "failed",
			independent: pass ? "pass" : "fail", publicVerified: arm !== "c-cheap",
			modelCalls: 1, tokens: 0, seconds: 75, terminalReason: pass ? "done" : "stopped",
		});
		if (arm === "b-new" && repeat === 1) {
			json(path.join(dir, "workflow-state.json"), {
				factory: { rejectedRevisions: [{ revision: "rev", reason: "lost passing check regression", round: 1 }] },
			});
		}
		write(path.join(dir, "work", rtl), "assign y = 1'b1;\n");
		const events = [
			{ type: "run_start", t: "2026-12-10T09:40:01.000Z" },
			{ type: "request", t: "2026-12-10T09:40:12.000Z" },
			pass
				? { type: "response", t: "2026-12-10T09:40:13.000Z", outputTokens: 12 }
				: { type: "run_end", t: to, reason: "time" },
		];
		write(path.join(dir, "traces", "worker", "trace.jsonl"), events.map(event => JSON.stringify(event)).join("\n"));
	}
	const vivado = path.join(root, "vivado.log");
	write(vivado, "VIVADO_START 2026-12-10T09:40:59.000Z\nVIVADO_END 2026-12-10T09:41:20.000Z\n");
	return { out, sources: { fixtureRoot, tasksRoot }, trialDir, vivado, manifest, keys };
}

it("pairs staged and native recovery trials while retaining budget failures", () => {
	const { out, sources, vivado } = setUp();
	const report = buildRecoveryReport(out, sources, vivado);
	expect(report.pairedTrials).toMatchObject({ both: 2, bothPass: 1, gained: 0, lost: 1, lostKeys: [`${task}#1`] });
	expect(report.majority.counts).toMatchObject({ lost: 1 });
	expect(report.trials.find(t => t.arm === "b-new" && t.repeat === 1)).toMatchObject({
		pass: false, invalid: false, outcome: "budget exhausted", publicPassJudgeFail: true,
		firstRequestSeconds: 12, workerStartupSeconds: 11, vivadoOverlap: true, rejectedRevisions: 1, lostCheckRollbacks: 1,
	});
	expect(report.trials.find(t => t.arm === "c-cheap")).toMatchObject({
		pass: true, finalDiff: { changed: 1 }, publicPass: null,
	});
});

it("keeps completed infrastructure losses in the scheduled denominator and requires full repeats for majority", () => {
	const { out, sources, trialDir } = setUp();
	fs.unlinkSync(path.join(trialDir("b-new", 1), "result.json"));
	json(path.join(trialDir("c-cheap", 1), "result.json"), { pass: true, status: "verified", independent: "unknown" });
	const report = buildRecoveryReport(out, sources);
	expect(report.trials).toHaveLength(6);
	expect(report.trials.find(t => t.arm === "b-new" && t.repeat === 1)).toMatchObject({ invalid: true });
	expect(report.trials.find(t => t.arm === "c-cheap" && t.repeat === 1)).toMatchObject({ pass: false, vivadoOverlap: null });
	expect(report.pairedTrials.both).toBe(1);
	expect(report.majority.excludedTasks).toEqual([task]);
});

it("rejects an unfinished run and a manifest that omits a scheduled pair", () => {
	const { out, sources, manifest, keys } = setUp();
	fs.unlinkSync(path.join(out, keys[0]!, "DONE"));
	expect(() => buildRecoveryReport(out, sources)).toThrow(/incomplete/i);
	json(path.join(out, "manifest.json"), { ...manifest, schedule: keys.slice(1) });
	expect(() => buildRecoveryReport(out, sources)).toThrow(/schedule/i);
});
