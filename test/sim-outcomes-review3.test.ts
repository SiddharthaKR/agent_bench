import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SessionEvent } from "../src/shared/api.ts";
import type { Exec, ExecResult, ToolContext } from "../src/types.ts";
import { simOutcomeFromText } from "../src/fpga/tool-output.ts";
import { runSim } from "../src/tools/run_sim.ts";
import { buildWalkthrough } from "../src/walkthrough.ts";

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

describe("review 3: count-aware failure matching", () => {
	it.each(["FAILURE: x", "3 mismatches", "1 mismatch", "$fatal called", "fatal error in tb", "2 fatals"])("fails on %s", async (line) => {
		const out = await sim(`PASS: a\n${line}\n`);
		expect(out.simOutcome?.status).toBe("failed");
	});
	it.each(["FAIL: 0", "0 failed", "0 errors", "0 mismatches", "PASS no error on overflow", "assertion holds", "0 TESTS FAILED"])("passes with %s", async (line) => {
		const out = await sim(`PASS: a\n${line}\n`);
		expect(out.simOutcome?.status).toBe("passed");
	});
	it("existing word-boundary behavior holds", async () => {
		expect((await sim("0 errors, bypass\n")).simOutcome?.status).toBe("incomplete");
	});
});
