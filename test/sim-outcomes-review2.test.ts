import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SessionEvent } from "../src/shared/api.ts";
import type { Exec, ExecResult, ToolContext } from "../src/types.ts";
import { simOutcomeFromText } from "../src/fpga/tool-output.ts";
import { runSim } from "../src/tools/run_sim.ts";
import { buildWalkthrough, checkLine } from "../src/walkthrough.ts";

let ws: string;
beforeEach(async () => {
	ws = await fs.mkdtemp(path.join(os.tmpdir(), "sim-review-"));
	await fs.writeFile(path.join(ws, "a.v"), "module a(input unused); endmodule\n");
	await fs.writeFile(path.join(ws, "t.v"), "module t(input unused); endmodule\n");
});
afterEach(() => fs.rm(ws, { recursive: true, force: true }));
const res = (p: Partial<ExecResult> = {}): ExecResult => ({ code: 0, stdout: "", stderr: "", timedOut: false, notFound: false, ...p });
const sim = (stdout: string, extra: Partial<ExecResult> = {}) => {
	let n = 0;
	const results = [res(), res({ stdout, ...extra })];
	const exec: Exec = async () => results[n++] ?? res();
	const ctx: ToolContext = { workspace: ws, exec, commands: { compile: ["iverilog", "-o", "{out}", "{files}"], simulate: ["vvp", "{out}"] } };
	return runSim.run({ files: "a.v t.v" }, ctx);
};

function walk(result: string, ok: boolean, simOutcome?: { status: "passed" | "incomplete" | "timeout" | "unavailable" | "failed" }) {
	const events: SessionEvent[] = [
		{ type: "step", id: "e", tool: "write_file", target: "a.v", status: "ok", thinking: "", call: "", result: "ok" },
		{ type: "proposal", id: "e", path: "a.v", isNew: false, diff: [{ kind: "add", text: "x", line: 1 }], state: "accepted" },
		{ type: "step", id: "c", tool: "compile", target: "a.v t.v", status: "ok", thinking: "", call: "@tool compile\nfiles: a.v t.v\n@end", result: "ok" },
		{ type: "step", id: "s", tool: "run_sim", target: "a.v t.v", status: ok ? "ok" : "error", thinking: "", call: "@tool run_sim\nfiles: a.v t.v\n@end", result, ...(simOutcome ? { simOutcome } : {}) },
	];
	return buildWalkthrough({ id: "w", events, modelCalls: 1, seconds: 1 })!;
}

describe("review 2: incomplete is neutral everywhere", () => {
	it.each([
		["no checks", "Simulation finished with no PASS or FAIL lines.\nNo effective checks ran, so nothing was verified.", true],
		["timeout", "Simulation timed out after 120 s.", false],
		["unavailable", 'The simulator "vvp" is not installed on this machine.', false],
	] as const)("%s: marked incomplete, not failed", (_n, text, ok) => {
		const wt = walk(text, ok);
		expect(wt.verdict?.state).toBe("incomplete");
		expect(wt.checks.find((c) => c.tool === "run_sim")).toMatchObject({ passed: false, incomplete: true });
	});
	it("a real failure and a pass are not marked incomplete", () => {
		expect(walk("Simulation failed: 1 failure lines, 0 pass lines.\nFAIL: x", false).checks.at(-1)?.incomplete).toBeUndefined();
		expect(walk("Simulation passed: 1 pass lines, 0 failures.", true, { status: "passed" }).checks.at(-1)?.incomplete).toBeUndefined();
	});
	it("structured simOutcome marks it too", () => {
		expect(walk("whatever", false, { status: "timeout" }).checks.at(-1)?.incomplete).toBe(true);
	});
});

describe("review 2: commit text agrees", () => {
	it("says INCOMPLETE for an inconclusive run and FAIL only for a failure", () => {
		const incomplete = walk("Simulation timed out after 120 s.", false).checks.at(-1)!;
		expect(checkLine(incomplete)).toBe("INCOMPLETE run_sim (a.v t.v)");
		const failed = walk("Simulation failed: 1 failure lines, 0 pass lines.\nFAIL: x", false).checks.at(-1)!;
		expect(checkLine(failed)).toMatch(/^FAIL run_sim/);
		expect(checkLine(walk("Simulation passed: 1 pass lines, 0 failures.", true, { status: "passed" }).checks.at(-1)!)).toMatch(/^PASS run_sim/);
	});
});
