import { describe, expect, it } from "vitest";
import type { SessionEvent } from "../src/shared/api.ts";
import { buildWalkthrough } from "../src/walkthrough.ts";

describe("buildWalkthrough", () => {
	it("returns null when a turn has no tool calls", () => {
		const events: SessionEvent[] = [
			{ type: "user", id: "u1", text: "Explain mux" },
			{ type: "agent", id: "a1", text: "A mux selects one input." },
		];
		expect(buildWalkthrough({ id: "w1", events, modelCalls: 1, seconds: 1.2 })).toBeNull();
	});

	it("summarizes a turn with two writes and a failing compile", () => {
		const events: SessionEvent[] = [
			{ type: "user", id: "u1", text: "Fix mux and compile" },
			{
				type: "step",
				id: "c1",
				tool: "write_file",
				target: "mux.v",
				status: "ok",
				thinking: "",
				call: "",
				result: "Wrote mux.v",
			},
			{
				type: "proposal",
				id: "c1",
				path: "mux.v",
				isNew: false,
				diff: [
					{ kind: "same", text: "module mux;", line: 1 },
					{ kind: "del", text: "  assign y = a;", line: 2 },
					{ kind: "add", text: "  assign y = sel ? b : a;", line: 2 },
					{ kind: "add", text: "  // fixed", line: 3 },
				],
				state: "accepted",
			},
			{
				type: "step",
				id: "c2",
				tool: "replace_lines",
				target: "tb.v",
				status: "ok",
				thinking: "",
				call: "",
				result: "Updated tb.v",
			},
			{
				type: "proposal",
				id: "c2",
				path: "tb.v",
				isNew: false,
				diff: [
					{ kind: "add", text: "  initial $finish;", line: 5 },
				],
				state: "accepted",
			},
			{
				type: "step",
				id: "c3",
				tool: "compile",
				target: "mux.v",
				status: "error",
				thinking: "",
				call: "",
				result: "Compiling mux.v...\nmux.v:2: error: syntax error\n1 error(s).",
			},
		];
		const wt = buildWalkthrough({
			id: "w1",
			events,
			modelCalls: 2,
			seconds: 3.45,
			tokensPerSec: 42.67,
		});
		expect(wt).toEqual({
			type: "walkthrough",
			id: "w1",
			files: [
				{ path: "mux.v", added: 2, removed: 1 },
				{ path: "tb.v", added: 1, removed: 0 },
			],
			checks: [
				{
					tool: "compile",
					target: "mux.v",
					passed: false,
					error: "mux.v:2: error: syntax error",
				},
			],
			verification: "failed",
			verdict: expect.objectContaining({ state: "failed" }),
			evidence: expect.objectContaining({ completion: "unverified", changedFiles: ["mux.v", "tb.v"] }),
			modelCalls: 2,
			toolCalls: 3,
			seconds: 3.5,
			tokensPerSec: 42.7,
		});
	});

	it("aggregates line counts from diffs across multiple accepted edits to the same file and ignores rejected ones", () => {
		const events: SessionEvent[] = [
			{
				type: "step",
				id: "c1",
				tool: "write_file",
				target: "a.v",
				status: "ok",
				thinking: "",
				call: "",
				result: "ok",
			},
			{
				type: "proposal",
				id: "c1",
				path: "a.v",
				isNew: true,
				diff: [
					{ kind: "add", text: "line 1", line: 1 },
					{ kind: "add", text: "line 2", line: 2 },
				],
				state: "accepted",
			},
			{
				type: "step",
				id: "c2",
				tool: "replace_lines",
				target: "a.v",
				status: "ok",
				thinking: "",
				call: "",
				result: "ok",
			},
			{
				type: "proposal",
				id: "c2",
				path: "a.v",
				isNew: false,
				diff: [
					{ kind: "del", text: "line 2", line: 2 },
					{ kind: "add", text: "line 2b", line: 2 },
				],
				state: "accepted",
			},
			{
				type: "step",
				id: "c3",
				tool: "write_file",
				target: "b.v",
				status: "rejected",
				thinking: "",
				call: "",
				result: "rejected",
			},
			{
				type: "proposal",
				id: "c3",
				path: "b.v",
				isNew: true,
				diff: [{ kind: "add", text: "ignored", line: 1 }],
				state: "rejected",
			},
			{
				type: "step",
				id: "c4",
				tool: "run_sim",
				target: "a.v",
				status: "ok",
				thinking: "",
				call: "",
				result: "PASS",
			},
		];
		const wt = buildWalkthrough({ id: "w2", events, modelCalls: 1, seconds: 1 });
		expect(wt).toEqual({
			type: "walkthrough",
			id: "w2",
			files: [{ path: "a.v", added: 3, removed: 1 }],
			checks: [{ tool: "run_sim", target: "a.v", passed: true }],
			// run_sim compiles before it simulates, so a passing simulation also satisfies compile.
			verification: "passed",
			verdict: expect.objectContaining({ state: "passed", remaining: [] }),
			evidence: expect.objectContaining({ completion: "verified", changedFiles: ["a.v"] }),
			modelCalls: 1,
			toolCalls: 4,
			seconds: 1,
		});
	});

	it("marks checks followed by a successful source edit as ranBeforeLastEdit with the changed path, while a later rerun stays fresh", () => {
		const events: SessionEvent[] = [
			{ type: "step", id: "s1", tool: "run_sim", target: "tb.v", status: "ok", thinking: "", call: "", result: "PASS" },
			{ type: "step", id: "s2", tool: "replace_lines", target: "rtl.v", status: "ok", thinking: "", call: "", result: "Updated rtl.v" },
			{ type: "proposal", id: "s2", path: "rtl.v", isNew: false, diff: [{ kind: "add", text: "wire x;", line: 3 }], state: "accepted" },
			{ type: "step", id: "s3", tool: "run_sim", target: "tb.v", status: "ok", thinking: "", call: "", result: "PASS" },
		];
		const wt = buildWalkthrough({ id: "w3", events, modelCalls: 1, seconds: 2 });
		expect(wt?.checks).toEqual([
			{ tool: "run_sim", target: "tb.v", passed: true, ranBeforeLastEdit: true, editedAfter: "rtl.v" },
			{ tool: "run_sim", target: "tb.v", passed: true },
		]);
	});

	it("does not mark a check as ranBeforeLastEdit when followed only by a rejected or failed edit", () => {
		const events: SessionEvent[] = [
			{ type: "step", id: "s1", tool: "compile", target: "rtl.v", status: "ok", thinking: "", call: "", result: "OK" },
			{ type: "step", id: "s2", tool: "write_file", target: "rtl.v", status: "ok", thinking: "", call: "", result: "Rejected" },
			{ type: "proposal", id: "s2", path: "rtl.v", isNew: false, diff: [{ kind: "add", text: "x", line: 1 }], state: "rejected" },
			{ type: "step", id: "s3", tool: "replace_lines", target: "rtl.v", status: "error", thinking: "", call: "", result: "Failed" },
		];
		const wt = buildWalkthrough({ id: "w4", events, modelCalls: 1, seconds: 1 });
		expect(wt?.checks).toEqual([
			{ tool: "compile", target: "rtl.v", passed: true },
		]);
	});

	it("gives a page written in plain chat no verification card", () => {
		const edit: SessionEvent = { type: "step", id: "e", tool: "write_file", target: "index.html", status: "ok", thinking: "", call: "", result: "Saved" };
		const proposal: SessionEvent = { type: "proposal", id: "e", path: "index.html", isNew: true, diff: [{ kind: "add", text: "<h1>Hi</h1>", line: 1 }], state: "accepted" };
		const wt = buildWalkthrough({ id: "page", events: [edit, proposal], modelCalls: 1, seconds: 1 });
		expect(wt?.verification).toBe("not-applicable");
		expect(wt?.evidence).toBeUndefined();
		expect(wt?.files.map((f) => f.path)).toEqual(["index.html"]);
	});

	it("labels edited code without a fresh check as not-run or stale", () => {
		const edit: SessionEvent = { type: "step", id: "e", tool: "write_file", target: "a.ts", status: "ok", thinking: "", call: "", result: "Saved" };
		const proposal: SessionEvent = { type: "proposal", id: "e", path: "a.ts", isNew: true, diff: [{ kind: "add", text: "x", line: 1 }], state: "accepted" };
		expect(buildWalkthrough({ id: "none", events: [edit, proposal], modelCalls: 1, seconds: 1 })?.verification).toBe("not-run");
		const oldCheck: SessionEvent = { type: "step", id: "c", tool: "compile", target: "a.ts", status: "ok", thinking: "", call: "", result: "OK" };
		expect(buildWalkthrough({ id: "stale", events: [oldCheck, edit, proposal], modelCalls: 1, seconds: 1 })?.verification).toBe("stale");
	});

	it("records a successful shell test and uses it to satisfy a declared command gate", () => {
		const events: SessionEvent[] = [
			{ type: "step", id: "e", tool: "write_file", target: "a.ts", status: "ok", thinking: "", call: "", result: "Saved" },
			{ type: "proposal", id: "e", path: "a.ts", isNew: true, diff: [{ kind: "add", text: "x", line: 1 }], state: "accepted" },
			{ type: "step", id: "c", tool: "run_shell", target: "", status: "ok", thinking: "", call: "@tool run_shell\ncommand: npm test\n@end", result: "PASS" },
		];
		const input = { id: "shell", events, modelCalls: 1, seconds: 1 };
		const undeclared = buildWalkthrough(input);
		expect(undeclared?.checks).toMatchObject([{ tool: "run_shell", passed: true }]);
		expect(undeclared?.verification).toBe("incomplete");
		expect(buildWalkthrough({ ...input, requiredChecks: ["command"] })?.verification).toBe("passed");
	});
});

describe("walkthrough completion gate", () => {
	const step = (id: string, tool: string, target: string, call = "", result = "ok"): SessionEvent => ({ type: "step", id, tool, target, status: "ok", thinking: "", call, result });
	const run = (extra: object) => buildWalkthrough({ id: "w", modelCalls: 1, seconds: 1, events: [step("1", "write_file", "rtl/a.sv"), step("2", "compile", "rtl/a.sv", "iverilog -g2012 rtl/a.sv"), step("3", "run_sim", "rtl/a.sv tb/tb.sv", "vvp .build/sim.out", "TEST PASSED")], ...extra })!.evidence!;

	it("verifies an RTL edit once the default compile and simulation checks pass, with changed files, checkpoint and repro", () => {
		const e = run({ checkpoint: "turn 2" });
		expect(e).toMatchObject({ completion: "verified", changedFiles: ["rtl/a.sv"], checkpoint: "turn 2", reproduction: "vvp .build/sim.out" });
		expect(e.latency).toBeUndefined();
	});
	it("uses the project's declared required checks and never verifies a non-RTL edit with none declared", () => {
		expect(run({ requiredChecks: ["compile", "simulation", "timing"] }).completion).toBe("unverified");
		const other = buildWalkthrough({ id: "w", modelCalls: 1, seconds: 1, events: [step("1", "write_file", "notes.txt"), step("2", "compile", "x", "iverilog x")] })!.evidence!;
		expect(other).toMatchObject({ completion: "unverified" });
		expect(other.unverified).toContain("Required No required checks configured");
	});
});
