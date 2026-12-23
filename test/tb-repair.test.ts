import { spawnSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { RepairProgress } from "../src/repair-progress.ts";
import { createSession } from "../src/session.ts";
import type { SessionEvent } from "../src/shared/api.ts";
import type { Session } from "../src/shared/engine.ts";
import type { Exec } from "../src/types.ts";
import { buildWalkthrough } from "../src/walkthrough.ts";

// TB-R5: a stop after 3 repairs without progress. Replayed over the 20 h0 tasks that simulated, it ends 10 runs early
// (t03 and t05) and none of them was graded a pass.
describe("RepairProgress", () => {
	const failed = (checks: number) => ({ status: "failed" as const, checks });
	const compileError = { status: "compile-error" as const };
	it("stops on the third repair that is no better than the best so far, and says why (EN/JA)", () => {
		const r = new RepairProgress();
		expect(r.note(["d.v", "tb.v"], failed(5), true, "FAIL q got 5 wanted 0", false)).toBeUndefined();
		expect(r.note(["tb.v", "d.v"], failed(10), true, "", false)).toBeUndefined();
		expect(r.note(["d.v", "tb.v"], compileError, true, "tb.v:156: syntax error", false)).toBeUndefined();
		// Back to the best is not progress, so a cosmetic edit does not reset the count.
		expect(r.note(["d.v", "tb.v"], failed(10), true, "", false)).toBeUndefined();
		const stop = r.note(["d.v", "tb.v"], compileError, true, "tb.v:157: syntax error", false)!;
		expect(stop).toContain("Stopped: 3 repairs in a row did not improve the simulation of d.v tb.v (best so far: failed with 10 passing checks)");
		expect(stop).toContain("do not claim it works");
		expect(stop).toContain("Last diagnostic:\ntb.v:157: syntax error");
		const ja = new RepairProgress();
		for (const outcome of [failed(1), compileError, compileError]) ja.note(["tb.v"], outcome, true, "x", true);
		expect(ja.note(["tb.v"], compileError, true, "x", true)).toContain("3 回修正しても tb.v のシミュレーションは良くなっていません");
	});
	it("does not count reruns without an edit, resets on progress, and never counts a run with no checks as progress", () => {
		const r = new RepairProgress();
		r.note(["tb.v"], compileError, true, "", false);
		for (let i = 0; i < 5; i++) expect(r.note(["tb.v"], compileError, false, "", false)).toBeUndefined();
		// A stimulus-only draft: the run has no checks, so it is no better than a compile error.
		r.note(["tb.v"], { status: "incomplete", checks: 0 }, true, "", false);
		r.note(["tb.v"], { status: "incomplete", checks: 0 }, true, "", false);
		expect(r.note(["tb.v"], { status: "timeout" }, true, "", false)).toContain("Stopped: 3 repairs");
		const p = new RepairProgress();
		p.note(["tb.v"], failed(1), true, "", false);
		p.note(["tb.v"], failed(1), true, "", false);
		p.note(["tb.v"], failed(1), true, "", false);
		expect(p.note(["tb.v"], failed(2), true, "", false)).toBeUndefined();
		expect(p.note(["tb.v"], { status: "unavailable" }, true, "", false)).toBeUndefined();
		expect(p.note(["other.v"], compileError, true, "", false)).toBeUndefined();
	});
});

const hasIcarus = spawnSync("iverilog", ["-V"], { windowsHide: true }).status === 0;
const DFF = (wrong: boolean) => `module dff(input clk, input reset, input en, input [3:0] d, output reg [3:0] q);\nalways @(posedge clk) if (reset) q <= 0; else if (${wrong ? "1'b1" : "en"}) q <= d;\nendmodule\n`;
const CHECKS = 'd = 5; en = 1; tick;\ncheck_hex("q", q, 5);\nd = 9; en = 0; tick;\ncheck_hex("q", q, 5);';
const call = (tool: string, args: string, body?: string) => `@tool ${tool}\n${args}${body === undefined ? "" : `\n---\n${body}`}\n@end`;
const skeleton = call("tb_skeleton", "design: dff.v\npath: tb_dff.v");
const sim = call("run_sim", "files: dff.v tb_dff.v");
const checks = (body: string) => call("tb_checks", "path: tb_dff.v", body);

describe.skipIf(!hasIcarus)("generated bench repairs in a session (real iverilog)", { timeout: 60_000 }, () => {
	let root: string;
	afterEach(() => fs.rm(root, { recursive: true, force: true }));
	const exec: Exec = async (program, args, opts) => {
		const r = spawnSync(program, args, { cwd: opts?.cwd, encoding: "utf8", windowsHide: true, timeout: 30_000 });
		return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "", timedOut: false, notFound: (r.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT" };
	};
	const open = async (replies: string[], wrong: boolean, ja: boolean) => {
		root = await fs.mkdtemp(path.join(os.tmpdir(), "tb-repair-"));
		const workspace = path.join(root, "work");
		await fs.mkdir(path.join(root, "agents", "fpga"), { recursive: true });
		await fs.mkdir(workspace, { recursive: true });
		await fs.writeFile(path.join(root, "agents", "fpga", "agent.json"), JSON.stringify({ name: "FPGA agent", tools: ["read_file", "write_file", "edit_text", "tb_skeleton", "tb_checks", "run_sim"], smallFileLines: 0 }));
		await fs.writeFile(path.join(root, "agents", "fpga", "prompt.md"), "You are an engineer.\n");
		await fs.writeFile(path.join(workspace, "dff.v"), DFF(wrong));
		let n = 0;
		const fetchFn = (async () => new Response(JSON.stringify({ choices: [{ message: { content: replies[n++] ?? (ja ? "完了しました。" : "Done.") }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 5 } }), { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
		const session = await createSession({ id: "s1", agentDir: path.join(root, "agents", "fpga"), workspace, server: { baseUrl: "http://fake/v1", model: "fake" }, commands: { compile: ["iverilog", "-g2012", "-o", "{out}", "{files}"], simulate: ["vvp", "{out}"] }, runsDir: path.join(root, "runs"), askFirst: false, exec, fetchFn, ...(ja ? { responseLanguage: "ja" as const } : {}) });
		return { session, workspace, calls: () => n };
	};
	const runTurn = async (session: Session, text: string) => {
		const done = new Promise<void>((resolve) => {
			let worked = false;
			const off = session.subscribe((e) => { if (e.type !== "status") return; if (e.state !== "idle") worked = true; else if (worked) { off(); resolve(); } });
		});
		session.send(text);
		await done;
	};
	const steps = (session: Session) => {
		const last = new Map<string, Extract<SessionEvent, { type: "step" }>>();
		for (const e of session.events) if (e.type === "step") last.set(e.id, e);
		return [...last.values()];
	};

	for (const ja of [false, true]) it(`stops after three repairs without progress on a wrong design and reports the mismatch (${ja ? "JA" : "EN"})`, async () => {
		const cosmetic = (i: number) => checks(`// try ${i}\n${CHECKS}`);
		const { session } = await open([skeleton, checks(CHECKS), sim, cosmetic(1), sim, cosmetic(2), sim, cosmetic(3), sim, cosmetic(4), sim, "Not fixed."], true, ja);
		await runTurn(session, ja ? "dff.v のテストベンチを書いて実行してください。" : "Write a testbench for dff.v and run it.");
		const sims = steps(session).filter((s) => s.tool === "run_sim");
		expect(sims).toHaveLength(4);
		expect(sims[0]!.result).toMatch(/First mismatch: tb_dff\.v:\d+ `check_hex\("q", q, 5\)`/);
		expect(sims[3]!.result).toContain(ja ? "3 回修正しても dff.v tb_dff.v のシミュレーションは良くなっていません" : "Stopped: 3 repairs in a row did not improve the simulation of dff.v tb_dff.v (best so far: failed with 1 passing checks)");
		// No tool ran after the stop: the fifth cosmetic repair and its simulation were never applied.
		expect(steps(session).filter((s) => s.tool === "tb_checks" && s.status === "ok")).toHaveLength(4);
	});

	for (const ja of [false, true]) it(`a pass goes stale when checks are removed by either path, a run with no checks stays unverified, and a real failing check comes back on a wrong design (${ja ? "JA" : "EN"})`, async () => {
		const { session, workspace } = await open([
			skeleton, checks(CHECKS), sim,
			// Stimulus only, through tb_checks: written, but no check runs.
			checks("d = 5; en = 1; tick;"), sim,
		], false, ja);
		await runTurn(session, ja ? "dff.v のテストベンチを書いて実行してください。" : "Write a testbench for dff.v and run it.");
		let sims = steps(session).filter((s) => s.tool === "run_sim");
		// A generated bench with no checks prints "FAIL no checks ran": unverified, and no mismatch is explained.
		expect(sims.map((s) => s.simOutcome?.status)).toEqual(["passed", "failed"]);
		expect(sims[1]!.result).toContain("FAIL no checks ran");
		expect(sims[1]!.result).not.toContain("First mismatch");
		const verdict = buildWalkthrough({ id: "v", events: session.events, modelCalls: 0, seconds: 0, checkTools: new Set(["run_sim"]) })?.verdict;
		expect(verdict?.passed ?? []).not.toContain("simulation");

		// The raw path: edit_text removes the checks after a pass; then a wrong design and the real checks come back.
		// A check that cannot tell the wrong design apart passes; the real hold check exposes it.
		const third = await open([
			skeleton, checks('d = 5; en = 1; tick;\ncheck_hex("q", q, 5);'), sim,
			call("edit_text", "path: tb_dff.v", '\t\tcheck_hex("q", q, 5);\n=======\n\t\t// no checks yet'),
			sim,
			checks(CHECKS), sim,
		], true, ja);
		await runTurn(third.session, ja ? "dff.v のテストベンチを書いて実行してください。" : "Write a testbench for dff.v and run it.");
		sims = steps(third.session).filter((s) => s.tool === "run_sim");
		expect(sims.map((s) => s.simOutcome?.status)).toEqual(["passed", "failed", "failed"]);
		expect(sims[1]!.result).toContain("FAIL no checks ran");
		expect(sims[2]!.result).toContain("expected 5, observed 9");
		expect(steps(third.session).filter((s) => s.tool === "edit_text").map((s) => s.status)).toEqual(["ok"]);
		const last = buildWalkthrough({ id: "v", events: third.session.events, modelCalls: 0, seconds: 0, checkTools: new Set(["run_sim"]) })?.verdict;
		expect(last?.passed ?? []).not.toContain("simulation");
	});
});
