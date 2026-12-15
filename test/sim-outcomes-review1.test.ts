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

describe("review 1: only run_sim's own phrasing means timeout or unavailable", () => {
	it("a FAIL line that mentions timed out stays failed", async () => {
		expect(simOutcomeFromText("FAIL: ack timed out got 0 wanted 1", false)).toBeUndefined();
		expect(walk("FAIL: ack timed out got 0 wanted 1", false).verdict?.state).toBe("failed");
		expect(walk("FAIL: tool is not installed correctly", false).verdict?.state).toBe("failed");
	});
	it("the runner's own sentences still classify", () => {
		expect(simOutcomeFromText("Simulation timed out after 120 s.", false)?.status).toBe("timeout");
		expect(simOutcomeFromText('The simulator "vvp" is not installed on this machine.', false)?.status).toBe("unavailable");
	});
});
