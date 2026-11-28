import { describe, it, expect } from "vitest";
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createWorkflowRun } from "../../../src/workflow.ts";
import type { Workflow } from "../../../src/shared/api.ts";

describe("cheap-first", () => {
	for (const pass of [true, false]) it(pass ? "stops after one passing answer" : "repairs a failed answer with the check text", async () => {
		const workspace = await mkdtemp(path.join(tmpdir(), "cheap-"));
		const flow: Workflow = JSON.parse(await readFile("examples/eval/workflows/cheap-first.json", "utf8"));
		let calls = 0;
		const repairs: string[] = [];
		const run = createWorkflowRun("test", flow, "design", {
			workspace,
			exec: async () => { throw Error("unexpected external command"); },
			runSpecial: async step => {
				if (step.type === "raw") calls++;
				return { ok: true, text: "done" };
			},
			checkProblem: async () => ({ ok: pass, text: "MISMATCH at cycle seven" }),
			runAgent: async (_step, task) => { calls++; repairs.push(task); return { ok: true, text: "fixed" }; },
		});
		await new Promise<void>(resolve => {
			run.subscribe(e => { if (e.type === "state" && ["done","failed"].includes(e.state.status)) resolve(); });
			run.start();
		});
		expect(run.state.status).toBe("done");
		expect(calls).toBe(pass ? 1 : 2);
		expect(repairs).toHaveLength(pass ? 0 : 1);
		if (!pass) expect(repairs[0]).toContain("MISMATCH at cycle seven");
	});
	it("reads project metrics by mode from results.tsv", async () => {
		const folder = await mkdtemp(path.join(tmpdir(), "project-deck-"));
		await writeFile(path.join(folder,"results.tsv"),"suite\tmode\tlevel\ttask\tattempt\tverdict\tseconds\tmodelCalls\tmodel\nproject\tharness\tpyrpl\tclip\t1\tPASS\t4\t3\tfake\n");
		const out = execFileSync(process.execPath, ["examples/eval/scripts/deck_numbers.mjs","--project",folder], {encoding:"utf8"});
		expect(out).toMatch(/Project, harness[^\n]+1 of 1[^\n]+3\.0\s*\|\s*4\.0/);
	});
	it("reports cheap-first calls and wall time from results", async () => {
		const folder = await mkdtemp(path.join(tmpdir(), "deck-"));
		await mkdir(path.join(folder, "sample"));
		await writeFile(path.join(folder, "sample/result.json"), JSON.stringify({ task:"sample", level:"dev", verdict:"PASS", toolCalls:0, modelCalls:2, seconds:7, model:"fake" }));
		const out = execFileSync(process.execPath, ["examples/eval/scripts/deck_numbers.mjs", folder, folder, folder], {encoding:"utf8"});
		expect(out).toMatch(/VerilogEval dev, cheap[^\n]+2\.0\s*\|\s*7\.0/);
	});

	it("reports a cheap-only run without raw or harness runs ('-' means not run)", async () => {
		const folder = await mkdtemp(path.join(tmpdir(), "deck-"));
		await mkdir(path.join(folder, "sample"));
		await writeFile(path.join(folder, "sample/result.json"), JSON.stringify({ task:"sample", level:"dev", verdict:"PASS", toolCalls:0, modelCalls:1, seconds:3, model:"fake" }));
		const out = execFileSync(process.execPath, ["examples/eval/scripts/deck_numbers.mjs", "-", "-", folder], {encoding:"utf8"});
		expect(out).toMatch(/VerilogEval dev, raw\s*\| not run/);
		expect(out).toMatch(/VerilogEval dev, cheap[^\n]+1 of 1/);
	});
});
