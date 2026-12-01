import { describe, expect, it, vi } from "vitest";
import { approvePlan, filesAffectedFromTurn, summarizeRestorePreview, walkthroughVerification } from "./safety.ts";
import { initialState, reduce } from "./reduce.ts";

describe("work safety helpers", () => {
	it("collects unique affected files from target turn onward", () => {
		const checkpoints = [
			{ turn: 1, time: "t1", message: "one", files: [{ path: "a.v", existed: false }] },
			{ turn: 2, time: "t2", message: "two", files: [{ path: "b.v", existed: true }, { path: "a.v", existed: true }] },
			{ turn: 3, time: "t3", message: "three", files: [{ path: "big.bin", existed: true, notRestorable: true }] },
		];
		expect(filesAffectedFromTurn(checkpoints, 2)).toEqual({
			restorable: ["b.v", "a.v"],
			notRestorable: ["big.bin"],
		});
		expect(filesAffectedFromTurn(checkpoints, 1)).toEqual({
			restorable: ["a.v", "b.v"],
			notRestorable: ["big.bin"],
		});
	});

	it("approvePlan switches mode to act and sends the approval message", async () => {
		const calls: string[] = [];
		const setMode = vi.fn(async (mode: "act" | "plan") => { calls.push(`mode:${mode}`); });
		const send = vi.fn(async (text: string) => { calls.push(`send:${text}`); });
		await approvePlan(setMode, send);
		expect(setMode).toHaveBeenCalledWith("act");
		expect(send).toHaveBeenCalledWith("Carry out the approved plan above.");
		expect(calls).toEqual(["mode:act", "send:Carry out the approved plan above."]);
	});

	it("reduces walkthrough events into the feed", () => {
		const wt = {
			type: "walkthrough",
			id: "w1",
			files: [{ path: "a.v", added: 2, removed: 1 }],
			checks: [{ tool: "compile", target: "a.v", passed: false, error: "syntax error" }],
			modelCalls: 1,
			toolCalls: 2,
			seconds: 1.5,
		};
		const next = reduce(initialState(), wt as never);
		expect(next.items).toHaveLength(1);
		expect(next.items[0]).toEqual(wt);
	});

	it("derives truthful verification for walkthroughs saved before the field existed", () => {
		const base = { type: "walkthrough" as const, id: "w", files: [{ path: "a.ts", added: 1, removed: 0 }], modelCalls: 1, toolCalls: 1, seconds: 1 };
		expect(walkthroughVerification({ ...base, checks: [] })).toBe("not-run");
		expect(walkthroughVerification({ ...base, checks: [{ tool: "test", target: "", passed: true, ranBeforeLastEdit: true }] })).toBe("stale");
		expect(walkthroughVerification({ ...base, checks: [{ tool: "test", target: "", passed: true }] })).toBe("passed");
	});

	it("groups restore preview items into restore, delete, conflict, and notRestorable", () => {
		const grouped = summarizeRestorePreview({
			turn: 2,
			files: [
				{ path: "a.v", action: "restore" },
				{ path: "b.v", action: "delete" },
				{ path: "c.v", action: "conflict", reason: "modified", diff: [{ kind: "del", text: "new", line: 1 }] },
				{ path: "big.bin", action: "not_restorable" },
			],
		});
		expect(grouped.restore.map((f) => f.path)).toEqual(["a.v"]);
		expect(grouped.delete.map((f) => f.path)).toEqual(["b.v"]);
		expect(grouped.conflict.map((f) => f.path)).toEqual(["c.v"]);
		expect(grouped.notRestorable.map((f) => f.path)).toEqual(["big.bin"]);
	});
});
