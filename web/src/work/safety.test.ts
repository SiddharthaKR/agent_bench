import { describe, expect, it, vi } from "vitest";
import { approvePlan, filesAffectedFromTurn, summarizeRestorePreview, verificationLabel, walkthroughVerification } from "./safety.ts";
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

	it("passes the server's incomplete verdict through and labels every state", () => {
		const base = { type: "walkthrough" as const, id: "w", files: [{ path: "a.sv", added: 1, removed: 0 }], checks: [], modelCalls: 1, toolCalls: 1, seconds: 1 };
		const item = (verification: string, verdict?: object) => ({ ...base, verification, ...(verdict ? { verdict } : {}) }) as never;
		expect(walkthroughVerification(item("incomplete"))).toBe("incomplete");
		expect(verificationLabel(item("passed", { state: "passed", passed: ["compile", "simulation"], remaining: [] }))).toBe("Verified");
		expect(verificationLabel(item("incomplete", { state: "incomplete", passed: ["compile"], remaining: ["simulation"] }))).toBe("Partly verified: simulation not run");
		expect(verificationLabel(item("passed", { state: "incomplete", passed: ["compile"], remaining: ["simulation"] }))).toBe("Partly verified: simulation not run");
		expect(verificationLabel(item("failed", { state: "failed", passed: [], remaining: [] }))).toBe("Check failed");
		expect(verificationLabel(item("stale", { state: "stale", passed: [], remaining: [], staleAfter: "rtl/c.sv" }))).toBe("Stale: rtl/c.sv edited after the last check");
		expect(verificationLabel(item("not-run", { state: "not-run", passed: [], remaining: [] }))).toBe("Not verified");
	});

	it("labels a saved walkthrough with no verdict from its verification field", () => {
		const base = { type: "walkthrough" as const, id: "w", files: [{ path: "a.sv", added: 1, removed: 0 }], checks: [], modelCalls: 1, toolCalls: 1, seconds: 1 };
		const label = (verification: string) => verificationLabel({ ...base, verification } as never);
		expect(label("passed")).toBe("Verified");
		expect(label("failed")).toBe("Check failed");
		expect(label("not-run")).toBe("Not verified");
		expect(label("stale")).toMatch(/^Stale/);
		expect(label("incomplete")).toMatch(/^Partly verified/);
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
