import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SessionEvent } from "../src/shared/api.ts";
import type { Exec, ExecResult, ToolContext, ToolOutput } from "../src/types.ts";
import { runSim } from "../src/tools/run_sim.ts";
import { buildWalkthrough } from "../src/walkthrough.ts";

/**
 * R10.1 expected shape: run_sim returns, next to ok and text, a structured field
 *   simOutcome: { status: SimStatus; checks?: number }
 * where SimStatus is "passed" | "failed" | "compile-error" | "timeout" | "unavailable" | "incomplete".
 * Only "passed" (with checks > 0) proves functional success. "checks" counts real PASS lines or
 * assertions and never counts a final summary line.
 */
type SimStatus = "passed" | "failed" | "compile-error" | "timeout" | "unavailable" | "incomplete";
type SimOutput = ToolOutput & { simOutcome?: { status: SimStatus; checks?: number } };

let ws: string;
beforeEach(async () => {
	ws = await fs.mkdtemp(path.join(os.tmpdir(), "sim-outcomes-"));
	await fs.writeFile(path.join(ws, "a.v"), "module a(input unused); endmodule\n");
	await fs.writeFile(path.join(ws, "t.v"), "module t(input unused); endmodule\n");
});
afterEach(() => fs.rm(ws, { recursive: true, force: true }));

const res = (p: Partial<ExecResult> = {}): ExecResult => ({ code: 0, stdout: "", stderr: "", timedOut: false, notFound: false, ...p });
function ctxFor(results: ExecResult[]): ToolContext {
	let n = 0;
	const exec: Exec = async () => results[n++] ?? res();
	return { workspace: ws, exec, commands: { compile: ["iverilog", "-o", "{out}", "{files}"], simulate: ["vvp", "{out}"] } };
}
const simulate = (sim: Partial<ExecResult>, compile: Partial<ExecResult> = {}) => runSim.run({ files: "a.v t.v" }, ctxFor([res(compile), res(sim)])) as Promise<SimOutput>;

/** Feeds the tool result the way a session records it: status from ok, text as the result. */
function verdictFor(out: ToolOutput) {
	const events: SessionEvent[] = [
		{ type: "step", id: "e", tool: "write_file", target: "a.v", status: "ok", thinking: "", call: "", result: "ok" },
		{ type: "proposal", id: "e", path: "a.v", isNew: false, diff: [{ kind: "add", text: "x", line: 1 }], state: "accepted" },
		{ type: "step", id: "c", tool: "compile", target: "a.v t.v", status: "ok", thinking: "", call: "@tool compile\nfiles: a.v t.v\n@end", result: "ok" },
		{ type: "step", id: "s", tool: "run_sim", target: "a.v t.v", status: out.ok ? "ok" : "error", thinking: "", call: "@tool run_sim\nfiles: a.v t.v\n@end", result: out.text },
	];
	return buildWalkthrough({ id: "w", events, modelCalls: 1, seconds: 1 })!;
}

describe("R10.1 simulation outcomes", () => {
	it("clean exit with no PASS or FAIL lines is incomplete, not a pass", async () => {
		const out = await simulate({ stdout: "starting\nfinished\n" });
		expect(out.simOutcome?.status).toBe("incomplete");
		expect(out.ok).toBe(false);
		expect(out.text).toMatch(/no effective checks/i);
		const wt = verdictFor(out);
		expect(wt.verdict?.state).not.toBe("passed");
		expect(wt.verdict?.remaining).toContain("simulation");
		expect(wt.evidence?.completion).not.toBe("verified");
	});

	it("a compile error is a compile failure", async () => {
		const out = await simulate({}, { code: 1, stderr: "a.v:1: syntax error" });
		expect(out.ok).toBe(false);
		expect(out.simOutcome?.status).toBe("compile-error");
		expect(verdictFor(out).verdict?.state).toBe("failed");
	});

	it.each(["Assertion failed: count != 3 at t=40", "$error: mismatch at time 40", "tb.sv:12: $fatal: bad"])("an assertion failure with exit 0 fails (%s)", async (line) => {
		const out = await simulate({ code: 0, stdout: `PASS: reset\n${line}\n` });
		expect(out.ok).toBe(false);
		expect(out.simOutcome?.status).toBe("failed");
		expect(verdictFor(out).verdict?.state).toBe("failed");
	});

	it("PASS lines followed by a FAIL fail the run", async () => {
		const out = await simulate({ stdout: "PASS: a\nPASS: b\nFAIL: c got 1 wanted 2\n" });
		expect(out.ok).toBe(false);
		expect(out.simOutcome?.status).toBe("failed");
		expect(verdictFor(out).verdict?.state).toBe("failed");
	});

	it("a final PASS summary after a failure never overrides it", async () => {
		const out = await simulate({ stdout: "FAIL: c got 1 wanted 2\nALL TESTS PASSED\n" });
		expect(out.simOutcome?.status).toBe("failed");
		expect(verdictFor(out).verdict?.state).toBe("failed");
	});

	it("a timeout is not a DUT pass and not a DUT failure", async () => {
		const out = await simulate({ code: null, timedOut: true });
		expect(out.ok).toBe(false);
		expect(out.simOutcome?.status).toBe("timeout");
		const wt = verdictFor(out);
		expect(wt.verdict?.state).toBe("incomplete");
		expect(wt.verdict?.remaining).toContain("simulation");
	});

	it("an unavailable simulator is incomplete, never passed", async () => {
		const out = await simulate({ code: null, notFound: true });
		expect(out.ok).toBe(false);
		expect(out.simOutcome?.status).toBe("unavailable");
		const wt = verdictFor(out);
		expect(wt.verdict?.state).toBe("incomplete");
		expect(wt.verdict?.remaining).toContain("simulation");
	});

	it("a checked pass counts the checks and not the summary line", async () => {
		const out = await simulate({ stdout: "PASS: a\nPASS: b\nPASS: c\nSummary: 3 tests passed\n" });
		expect(out.ok).toBe(true);
		expect(out.simOutcome).toEqual({ status: "passed", checks: 3 });
		const wt = verdictFor(out);
		expect(wt.verdict).toMatchObject({ state: "passed", remaining: [] });
	});

	it("a summary line alone is not a check", async () => {
		const out = await simulate({ stdout: "Summary: all tests passed\n" });
		expect(out.simOutcome?.status).toBe("incomplete");
		expect(verdictFor(out).verdict?.state).not.toBe("passed");
	});
});
