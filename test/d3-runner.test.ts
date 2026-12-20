import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runAgent, type RunOptions } from "../src/agent.ts";
import type { Exec } from "../src/types.ts";
import { CONFIGS, protectFor, refUsed, retryPrompt, runTask, summaryTable, type CaseJson, type Deps, type JudgeResult } from "../evals/d3/run.ts";

const okExec: Exec = async () => ({ code: 0, stdout: "", stderr: "", timedOut: false, notFound: false });
const SEALED_MARKER = "SEALED_REFERENCE_MARKER_91x";
const JUDGE_TEXT = "JUDGE_SECRET_DETAIL_77q";

let root: string;
let caseDir: string;
let out: string;

const caseJson: CaseJson = {
	id: "tiny", family: "counter", split: "unseen", top: "cnt", editable: ["rtl/cnt.sv"],
	report: { en: "The counter never increments.", ja: "カウンタが増えません。" },
	publicBench: "tb/tb_public.sv", publicTop: "tb_public", defects: ["lost-update"],
};

beforeEach(async () => {
	root = await mkdtemp(path.join(os.tmpdir(), "d3runner-"));
	caseDir = path.join(root, "case");
	out = path.join(root, "out");
	await mkdir(path.join(caseDir, "workspace/rtl"), { recursive: true });
	await mkdir(path.join(caseDir, "workspace/tb"), { recursive: true });
	await mkdir(path.join(caseDir, "sealed/reference"), { recursive: true });
	await writeFile(path.join(caseDir, "case.json"), JSON.stringify(caseJson));
	await writeFile(path.join(caseDir, "workspace/rtl/cnt.sv"), "module cnt(input clk, output reg q);\nendmodule\n");
	await writeFile(path.join(caseDir, "workspace/tb/tb_public.sv"), "module tb_public; endmodule\n");
	await writeFile(path.join(caseDir, "sealed/reference/cnt.sv"), `// ${SEALED_MARKER}\n`);
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

function scripted(replies: string[]) {
	const requests: Array<{ messages: Array<{ role: string; content: string }> }> = [];
	const fetchFn = (async (_u: unknown, init?: { body?: unknown }) => {
		requests.push(JSON.parse(String(init?.body)));
		const content = replies[requests.length - 1] ?? "Done.";
		return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } }), { status: 200, headers: { "content-type": "application/json" } });
	}) as unknown as typeof fetch;
	return { fetchFn, requests };
}

function deps(fetchFn: typeof fetch, seen: RunOptions[], judgeVerdicts: Array<JudgeResult["verdict"]>): Deps {
	let j = 0;
	return {
		fetchFn,
		runAgent: (o) => { seen.push(o); return runAgent(o); },
		runPublic: async (_id, ws) => {
			const present = existsSync(path.join(ws, "sealed")) || (await readdir(ws, { recursive: true })).some((f) => String(f).includes("reference"));
			expect(present).toBe(false);
			return { pass: false, firstFailure: "FAIL tb_public: q stuck at 0", output: "", ms: 1 };
		},
		judge: async (_id, ws) => {
			expect(await readFile(path.join(ws, "rtl/cnt.sv"), "utf8")).not.toContain(SEALED_MARKER);
			const verdict = judgeVerdicts[j++] ?? "fail";
			return { verdict, ...(verdict === "fail" ? { firstFailure: JUDGE_TEXT, detail: JUDGE_TEXT } : {}), ms: 1 };
		},
		retrieve: () => [{ id: "fifo_v3", score: 2.5 }],
		format: (refs) => `References: ${refs.map((r) => r.id).join(",")}`,
	};
}

const server = { baseUrl: "http://fake/v1", model: "fake" };
const base = (config: "A" | "B" | "C" | "D" | "E", d: Deps, extra: Partial<Parameters<typeof runTask>[0]> = {}) => ({
	caseDir, config, lang: "en" as const, repeat: 1, model: "fake", server, serverName: "fake", outDir: out,
	commands: { compile: ["iverilog", "-o", "{out}", "{files}"], simulate: ["vvp", "{out}"] }, exec: okExec, deps: d, ...extra,
});

describe("D3 runner", () => {
	it("never copies sealed/, keeps judge text out of retry prompts, passes config flags, and writes metrics", async () => {
		const model = scripted([
			"@tool write_file\npath: rtl/cnt.sv\n---\nmodule cnt(input clk, output reg q);\nalways @(posedge clk) q <= ~q;\nendmodule\n@end",
			"Fixed the toggle.",
			"@tool write_file\npath: rtl/cnt.sv\n---\nmodule cnt(input clk, output reg q);\nalways @(posedge clk) q <= ~q;\nendmodule\n@end",
			"Done again.",
		]);
		const seen: RunOptions[] = [];
		const row = await runTask(base("D", deps(model.fetchFn, seen, ["fail", "pass"])));
		expect(row.verdict).toBe("pass");
		expect(row.firstJudgePassAttempt).toBe(2);
		expect(row.firstAttemptSuccess).toBe(false);
		expect(row.attemptsUsed).toBe(2);
		expect(row.wholeFileRewrites).toBe(2);
		expect(row.refsDelivered).toBe(2);
		expect(row.refIds).toEqual(["fifo_v3", "fifo_v3"]);
		// Config flags reach runAgent; run_sim only in E.
		expect(seen).toHaveLength(2);
		const o = seen[0] as RunOptions & { editLint?: boolean; editIntegrity?: boolean };
		expect([o.editLint, o.editIntegrity, o.compileAfterEdit, o.errorLibraryHints, o.captureEdits]).toEqual([true, true, true, true, true]);
		expect(o.overrides?.tools).not.toContain("run_sim");
		expect(o.protect).toEqual(["tb/"]);
		expect(o.workspace).not.toContain("sealed");
		// Retry prompt: same task, public failing line, diff; never judge text or the sealed reference.
		const all = JSON.stringify(model.requests);
		expect(all).toContain("FAIL tb_public: q stuck at 0");
		expect(all).not.toContain(JUDGE_TEXT);
		expect(all).not.toContain(SEALED_MARKER);
		expect(retryPrompt(caseJson, "en", { publicPass: true }, "")).toContain("independent check still fails");
		expect(retryPrompt(caseJson, "en", { publicPass: true }, "")).not.toContain(JUDGE_TEXT);
		// Metrics rows and summary.
		expect(row.modelCalls).toBeGreaterThanOrEqual(4);
		expect(row.outputTokens).toBeGreaterThan(0);
		expect(summaryTable([row])).toContain("| D |");
		const saved = (await readFile(path.join(out, "results.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l));
		expect(saved).toHaveLength(1);
		expect(saved[0]).toMatchObject({ case: "tiny", config: "D", verdict: "pass", attemptsUsed: 2 });
	});

	it("config A is the baseline and E adds run_sim", async () => {
		const seenA: RunOptions[] = [];
		await runTask(base("A", deps(scripted(["Done."]).fetchFn, seenA, ["pass"])));
		const a = seenA[0] as RunOptions & { editLint?: boolean; editIntegrity?: boolean };
		expect([a.editLint, a.editIntegrity]).toEqual([false, false]);
		expect(a.task).not.toContain("References:");
		const seenE: RunOptions[] = [];
		await runTask(base("E", deps(scripted(["Done."]).fetchFn, seenE, ["pass"])));
		expect(seenE[0]!.overrides?.tools).toContain("run_sim");
		expect(CONFIGS.B).toEqual({ editLint: true, editIntegrity: false, refs: false, runSim: false });
	});

	it("classifies a model-server failure as infra", async () => {
		const fetchFn = (async () => new Response("boom", { status: 500 })) as unknown as typeof fetch;
		const row = await runTask(base("A", deps(fetchFn, [], ["fail", "fail", "fail"]), { maxAttempts: 3 }));
		expect(row.verdict).toBe("infra");
		expect(row.infra).toBe(true);
		expect(row.attemptsUsed).toBeLessThanOrEqual(1);
	}, 60_000);

	it("aborts as infra when the served context is wrong", async () => {
		const d = { ...deps(scripted([]).fetchFn, [], []), checkContext: async () => ({ ok: false, loaded: 8192 }) };
		const row = await runTask(base("A", d));
		expect(row.verdict).toBe("infra");
		expect(row.infraReason).toContain("8192");
	});

	it("helpers: protect folder, reference-used heuristic", () => {
		expect(protectFor("tb\\tb_public.sv")).toEqual(["tb/"]);
		expect(protectFor("tb_public.sv")).toEqual(["tb_public.sv"]);
		expect(refUsed([{ id: "fifo_v3" }, { id: "lzc" }], "uses fifo_v3 style", "")).toBe(1);
	});
});
