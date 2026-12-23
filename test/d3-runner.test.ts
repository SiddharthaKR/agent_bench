import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runAgent, type RunOptions } from "../src/agent.ts";
import type { Exec } from "../src/types.ts";
import * as runner from "../evals/d3/run.ts";
import { CONFIGS, countTrace, failureIdentity, protectFor, refUsed, retryPrompt, runMatrix, runTask, summaryTable, type CaseJson, type Deps, type JudgeResult } from "../evals/d3/run.ts";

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
const base = (config: "A" | "B" | "C" | "D" | "D0" | "E", d: Deps, extra: Partial<Parameters<typeof runTask>[0]> = {}) => ({
	caseDir, config, lang: "en" as const, repeat: 1, model: "fake", server, serverName: "fake", outDir: out,
	commands: { compile: ["iverilog", "-o", "{out}", "{files}"], simulate: ["vvp", "{out}"] }, exec: okExec, deps: d, ...extra,
});

describe("D3 runner", () => {
	it("dedupes only unstable cycle/time and workspace formatting in English and Japanese", () => {
		for (const [a, b] of [
			["FAIL C:\\tmp\\task\\workspace\\tb_public.sv: lane1 expected 0 got 1 cycle 84", "FAIL /tmp/other/workspace/tb_public.sv: lane1 expected 0 got 1 cycle 99"],
			["失敗 C:\\tmp\\task\\workspace\\tb_public.sv: lane1 期待値 0 実測値 1 時刻 84 サイクル 7", "失敗 /tmp/other/workspace/tb_public.sv: lane1 期待値 0 実測値 1 時刻 99 サイクル 12"],
		]) expect(failureIdentity(a)).toBe(failureIdentity(b));
		expect(failureIdentity("lane1 expected 0 got 1")).not.toBe(failureIdentity("lane2 expected 0 got 1"));
		expect(failureIdentity("lane1 expected 0 got 1")).not.toBe(failureIdentity("lane1 expected 1 got 0"));
	});

	it("counts whole-file rewrites only for matched successful write results", () => {
		const calls = [
			{ type: "tool_call", id: "ok", tool: "write_file", args: { path: "rtl/cnt.sv" } },
			{ type: "tool_result", id: "ok", tool: "write_file", ok: true, edit: true },
			{ type: "tool_call", id: "bad", tool: "write_file", args: { path: "rtl/cnt.sv" } },
			{ type: "tool_result", id: "bad", tool: "write_file", ok: false, edit: false },
			{ type: "tool_call", id: "other", tool: "write_file", args: { path: "rtl/other.sv" } },
			{ type: "tool_result", id: "other", tool: "write_file", ok: true, edit: true },
		];
		expect(countTrace(calls, ["rtl/cnt.sv"]).rewrites).toBe(1);
	});

	it("separates interactive sim requests, completed tool time, guard skips, and public/judge time", () => {
		const counts = countTrace([
			{ type: "tool_call", tool: "run_sim", args: { files: "rtl/cnt.sv" } },
			{ type: "tool_result", tool: "run_sim", ok: true, ms: 37 },
			{ type: "tool_call", tool: "run_sim", args: { files: "rtl/cnt.sv" } },
			{ type: "guard", tool: "run_sim", reason: "advisory after run" },
			{ type: "guard", tool: "run_sim", blocked: true, reason: "repeated simulation" },
		], ["rtl/cnt.sv"]);
		expect(counts.simRequests).toBe(2); // blocked requests already have a tool_call trace
		expect(counts.simMs).toBe(37);
		expect(counts.simGuardSkips).toBe(1);
		const d = deps(scripted([]).fetchFn, [], ["pass"]);
		d.runPublic = async () => ({ pass: true, output: "", ms: 11 });
		d.judge = async () => ({ verdict: "pass", ms: 23 });
		return runTask(base("A", d)).then((row) => {
			expect(row.attempts[0]).toMatchObject({ publicMs: 11, judgeMs: 23, interactiveSimRequests: 0, interactiveSimMs: 0, simGuardSkips: 0 });
			expect(row.publicMs).toBe(11);
			expect(row.judgeMs).toBe(23);
			expect(row.simCalls).toBe(1); // legacy aggregate still includes one public check
		});
	});
	it("never copies sealed/, keeps judge text out of retry prompts, passes config flags, and writes metrics", async () => {
		const model = scripted([
			"@tool write_file\npath: rtl/cnt.sv\n---\nmodule cnt(input clk, output reg q);\nalways @(posedge clk) q <= ~q;\nendmodule\n@end",
			"Fixed the toggle.",
			"@tool write_file\npath: rtl/cnt.sv\n---\nmodule cnt(input clk, output reg q);\nalways @(posedge clk) q <= ~q;\nendmodule\n@end",
			"Done again.",
		]);
		const seen: RunOptions[] = [];
		const d = deps(model.fetchFn, seen, ["fail", "pass"]);
		const failing = d.runPublic;
		let pubCalls = 0;
		// Reproduction and attempt 1 fail publicly; attempt 2 passes publicly.
		d.runPublic = async (id, ws) => (++pubCalls >= 3 ? { pass: true, output: "", ms: 1 } : failing(id, ws));
		const row = await runTask(base("D", d));
		expect(row.verdict).toBe("pass");
		expect(row.firstJudgePassAttempt).toBe(2);
		expect(row.firstAttemptSuccess).toBe(false);
		expect(row.attemptsUsed).toBe(2);
		expect(row.wholeFileRewrites).toBe(2);
		// Same public failure on the retry: the reference is not repeated.
		expect(row.refsDelivered).toBe(1);
		expect(row.refIds).toEqual(["fifo_v3"]);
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

	it("budget plumbing: every arm records the same explicit attempt seconds, distinct from the server timeout", async () => {
		const ATTEMPT_SECONDS = (runner as Record<string, unknown>).ATTEMPT_SECONDS;
		expect(typeof ATTEMPT_SECONDS, "evals/d3/run.ts must export ATTEMPT_SECONDS").toBe("number");
		const slowServer = { ...server, seconds: 900 };
		const rows = [];
		const seen: RunOptions[] = [];
		for (const config of ["C", "D0", "D", "E"] as const) {
			const d = deps(scripted([]).fetchFn, seen, ["fail"]);
			d.retrieveFrozen = () => []; d.formatFrozen = () => "";
			rows.push(await runTask(base(config, d, { maxAttempts: 1, server: slowServer })));
		}
		// The agent receives the explicit attempt limit, never undefined (which silently means agent.json's 600 s).
		expect(seen.map((o) => o.maxSeconds)).toEqual([ATTEMPT_SECONDS, ATTEMPT_SECONDS, ATTEMPT_SECONDS, ATTEMPT_SECONDS]);
		for (const r of rows) {
			const row = r as unknown as Record<string, unknown>;
			expect(row.attemptSeconds).toBe(ATTEMPT_SECONDS);
			expect(row.serverTimeoutSeconds).toBe(900);
			for (const a of r.attempts) expect((a as unknown as Record<string, unknown>).attemptSeconds).toBe(ATTEMPT_SECONDS);
		}
	});

	for (const lang of ["en", "ja"] as const) {
		it(`[${lang}] D0 replays the original 0808918 retrieval: frozen retriever, original query, no dedup`, async () => {
			const d = deps(scripted([]).fetchFn, [], ["fail", "fail"]);
			const frozen: string[] = [];
			d.retrieve = () => { throw new Error("D0 must not call the revised retriever"); };
			d.retrieveFrozen = (q) => { frozen.push(q.text); return [{ id: "cdc_fifo_gray", score: 9 }]; };
			d.formatFrozen = (refs) => `Frozen: ${refs.map((r) => r.id).join(",")}`;
			const seen: RunOptions[] = [];
			d.runAgent = (o) => { seen.push(o); return runAgent(o); };
			const row = await runTask(base("D0", d, { lang, maxAttempts: 2 }));
			expect(CONFIGS.D0).toMatchObject({ editLint: true, editIntegrity: true, refs: true, runSim: false });
			// Same public failure on both attempts: the original repeats the reference.
			expect(row.attempts.map((x) => x.refIds)).toEqual([["cdc_fifo_gray"], ["cdc_fifo_gray"]]);
			expect(frozen[0]).toBe(`${caseJson.report[lang]}\nFAIL tb_public: q stuck at 0`);
			expect(seen[0]!.task).toContain("Frozen: cdc_fifo_gray");
		});

		it(`[${lang}] dedups references per task on unchanged public evidence and resets for a new task`, async () => {
			const calls: Array<{ text: string; excludeIds?: string[] }> = [];
			const d = deps(scripted([]).fetchFn, [], ["fail", "fail", "fail"]);
			// The retriever ignores excludeIds: the runner must still filter its final list.
			d.retrieve = (q, o) => { calls.push({ text: q.text, excludeIds: (o as { excludeIds?: string[] }).excludeIds }); return [{ id: "fifo_v3", score: 2.5 }, { id: "p-width-wrap", score: 1.5 }]; };
			const row = await runTask(base("D", d, { lang, maxAttempts: 3 }));
			expect(calls[0]!.excludeIds ?? []).toEqual([]);
			expect(calls[1]!.excludeIds).toEqual(["fifo_v3", "p-width-wrap"]);
			expect(row.attempts.map((x) => x.refIds)).toEqual([["fifo_v3", "p-width-wrap"], [], []]);
			expect(row.refIds).toEqual(["fifo_v3", "p-width-wrap"]);
			expect(row.refsDelivered).toBe(2);
			expect(row.attempts[1]!.refReason).toBe("repeat-suppressed");
			expect(row.attempts[1]!.refsSuppressed).toEqual(["fifo_v3", "p-width-wrap"]);
			expect(row.attempts[0]!.refReason).toBe("delivered");
			expect(row.attempts[0]!.refScores).toEqual([2.5, 1.5]);
			expect(row.refsUsedMethod).toBe("text-match-heuristic");
			// Initial reproduction is logged separately and not counted as a solver sim call.
			expect(row.reproduction).toMatchObject({ simCalls: 1, pass: false });
			expect(row.simCalls).toBe(3);
			// A fresh task may receive the same reference again.
			calls.length = 0;
			const row2 = await runTask(base("D", d, { lang, maxAttempts: 1 }));
			expect(calls[0]!.excludeIds ?? []).toEqual([]);
			expect(row2.refIds).toEqual(["fifo_v3", "p-width-wrap"]);
		});

		it(`[${lang}] a changed public failure makes a delivered reference eligible again`, async () => {
			const d = deps(scripted([]).fetchFn, [], ["fail", "fail"]);
			let n = 0;
			d.runPublic = async () => ({ pass: false, firstFailure: n++ < 1 ? "FAIL tb_public: q stuck at 0" : "FAIL tb_public: q toggles twice", output: "", ms: 1 });
			d.retrieve = () => [{ id: "fifo_v3", score: 2.5 }];
			const row = await runTask(base("D", d, { lang, maxAttempts: 2 }));
			expect(row.attempts.map((x) => x.refIds)).toEqual([["fifo_v3"], ["fifo_v3"]]);
		});

		it(`[${lang}] after a public pass the query never falls back to the initial failure`, async () => {
			const d = deps(scripted([]).fetchFn, [], ["fail", "fail"]);
			let n = 0;
			// Reproduction fails, then the public bench passes (a mock may still leave stale text).
			d.runPublic = async () => (n++ === 0 ? { pass: false, firstFailure: "FAIL tb_public: INITIAL_ONLY", output: "", ms: 1 } : { pass: true, firstFailure: "STALE_TEXT", output: "", ms: 1 });
			const texts: string[] = [];
			d.retrieve = (q) => { texts.push(q.text); return []; };
			const seen: RunOptions[] = [];
			d.runAgent = (o) => { seen.push(o); return runAgent(o); };
			await runTask(base("D", d, { lang, maxAttempts: 2 }));
			expect(texts[0]).toContain("INITIAL_ONLY");
			expect(texts[1]).not.toContain("INITIAL_ONLY");
			expect(texts[1]).not.toContain("STALE_TEXT");
			expect(texts[1]).toContain(caseJson.report[lang]);
			expect(seen[1]!.task).not.toContain("INITIAL_ONLY");
			expect(seen[1]!.task).not.toContain("STALE_TEXT");
		});

		it(`[${lang}] a sealed-judge pass with a failing public bench is not a pass`, async () => {
			const row = await runTask(base("A", deps(scripted([]).fetchFn, [], ["pass", "pass"]), { lang, maxAttempts: 2 }));
			expect(row.verdict).toBe("fail");
			expect(row.firstJudgePassAttempt).toBeNull();
			expect(row.attempts.map((x) => x.judgePassPublicFail)).toEqual([true, true]);
		});
	}

	it("passes only when the judge and the public bench both pass", async () => {
		const d = deps(scripted([]).fetchFn, [], ["pass"]);
		d.runPublic = async () => ({ pass: true, output: "", ms: 1 });
		const row = await runTask(base("A", d));
		expect(row.verdict).toBe("pass");
		expect(row.firstJudgePassAttempt).toBe(1);
	});

	it("explicit public infrastructure is infra, not a model failure", async () => {
		const d = deps(scripted([]).fetchFn, [], ["fail"]);
		d.runPublic = async () => ({ pass: false, infra: true, firstFailure: "simulator unavailable", output: "", ms: 1 });
		const row = await runTask(base("A", d));
		expect(row.verdict).toBe("infra");
		expect(row.infraReason).toContain("public bench infrastructure");
		// Also on the initial reproduction, before any model work.
		const seen: RunOptions[] = [];
		const d2 = deps(scripted([]).fetchFn, seen, ["fail"]);
		d2.runPublic = d.runPublic;
		const row2 = await runTask(base("D", d2));
		expect(row2.verdict).toBe("infra");
		expect(seen).toHaveLength(0);
	});

	it("matrix refuses a nonempty output folder before any live work", async () => {
		await mkdir(out, { recursive: true });
		await writeFile(path.join(out, "results.jsonl"), "{\"old\":1}\n");
		let started = 0;
		await expect(runMatrix({ outDir: out, tasks: [{ label: "x", run: async () => { started++; throw new Error("unreachable"); } }] })).rejects.toThrow(/not empty/);
		expect(started).toBe(0);
		expect(await readFile(path.join(out, "results.jsonl"), "utf8")).toBe("{\"old\":1}\n");
	});

	it("matrix stops between tasks on outDir/STOP and keeps the partial summary", async () => {
		const d = deps(scripted([]).fetchFn, [], ["fail", "fail", "fail"]);
		const tasks = [1, 2, 3].map((rep) => ({
			label: `tiny A en #${rep}`,
			run: async () => { const r = await runTask(base("A", d, { repeat: rep, maxAttempts: 1 })); if (rep === 1) await writeFile(path.join(out, "STOP"), ""); return r; },
		}));
		const res = await runMatrix({ outDir: out, tasks });
		expect(res.stopped).toBe(true);
		expect(res.rows).toHaveLength(1);
		const saved = (await readFile(path.join(out, "results.jsonl"), "utf8")).trim().split("\n");
		expect(saved).toHaveLength(1);
		const summary = await readFile(path.join(out, "summary.md"), "utf8");
		expect(summary).toContain("| A |");
		expect(summary).toMatch(/STOP/);
		expect(summary).toContain("1/3");
	});

	it("helpers: protect folder, reference-used heuristic", () => {
		expect(protectFor("tb\\tb_public.sv")).toEqual(["tb/"]);
		expect(protectFor("tb_public.sv")).toEqual(["tb_public.sv"]);
		expect(refUsed([{ id: "fifo_v3" }, { id: "lzc" }], "uses fifo_v3 style", "")).toBe(1);
	});
});
