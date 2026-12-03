import { describe, expect, it } from "vitest";
import { initialState, reduce, isCommandProposal, pendingCommandFor, pendingEdits } from "./reduce.ts";

describe("work events", () => {
	it("updates an item without moving it or mutating earlier state", () => {
		const first = reduce(initialState(), { type: "agent", id: "a", text: "First" });
		const second = reduce(first, { type: "user", id: "b", text: "Next" });
		const updated = reduce(second, { type: "agent", id: "a", text: "Updated" });
		expect(updated.items.map((item) => item.id)).toEqual(["a", "b"]);
		expect(updated.items[0]).toMatchObject({ text: "Updated" });
		expect(first.items[0]).toMatchObject({ text: "First" });
	});
	it("keeps a proposal and the step it belongs to as two items, though they share an id", () => {
		const step = { type: "step", id: "call_1", tool: "replace_lines", target: "a.v", status: "running", thinking: "", call: "", result: "" } as const;
		let state = reduce(initialState(), step);
		state = reduce(state, { type: "proposal", id: "call_1", path: "a.v", isNew: false, diff: [], state: "pending" });
		state = reduce(state, { ...step, status: "waiting" });
		expect(state.items.map((item) => item.type)).toEqual(["step", "proposal"]);
		expect(state.items[0]).toMatchObject({ status: "waiting" });
		state = reduce(state, { type: "proposal", id: "call_1", path: "a.v", isNew: false, diff: [], state: "accepted" });
		expect(state.items[1]).toMatchObject({ state: "accepted" });
		expect(state.items).toHaveLength(2);
	});
	it("concatenates both stream kinds and clears them on messages and steps", () => {
		let state = reduce(initialState(), { type: "stream", kind: "thinking", delta: "Think" });
		state = reduce(state, { type: "stream", kind: "text", delta: "\nReply" });
		expect(state.stream).toBe("Think\nReply");
		state = reduce(state, { type: "agent", id: "a", text: "Done" });
		expect(state.stream).toBe("");
	});
	it("keeps status, usage and changed paths outside the feed", () => {
		let state = reduce(initialState(), { type: "status", state: "waiting" });
		state = reduce(state, { type: "usage", modelCalls: 2, contextTokens: 40, outputTokens: 8 });
		state = reduce(state, { type: "file", path: "new.sv" });
		state = reduce(state, { type: "file", path: "new.sv" });
		expect(state.status).toBe("waiting");
		expect(state.usage?.contextTokens).toBe(40);
		expect(state.files).toEqual(["new.sv"]);
		expect(state.items).toEqual([]);
	});
	it("uses completion order for tool output when earlier steps finish later", () => {
		const step = { type: "step", tool: "compile", target: "top.sv", status: "running", thinking: "", call: "", result: "" } as const;
		let state = reduce(initialState(), { ...step, id: "a" });
		state = reduce(state, { ...step, id: "b", status: "ok", result: "PASS" });
		state = reduce(state, { ...step, id: "a", status: "error", result: "FAIL" });
		expect(state.output?.id).toBe("a");
		expect(reduce(state, { type: "reset" })).toEqual(initialState());
	});
	it("retains completed shell output after the agent's reply and unrelated tool results", () => {
		const base = { type: "step", status: "ok", target: "", thinking: "", call: "" } as const;
		const command = { ...base, id: "shell", tool: "run_shell", result: "Exit code: 0\nhello" };
		let state = reduce(initialState(), command);
		state = reduce(state, { ...base, id: "file", tool: "read_file", result: "source code" });
		state = reduce(state, { type: "agent", id: "a", text: "Done" });
		expect(state.output).toEqual(command);
	});
});

it("keeps a question and its answer in the work feed", () => {
	const question = { type: "question" as const, id: "q", question: "Latency?", assumption: "One cycle.", answer: null };
	const waiting = reduce(reduce(initialState(), { type: "status", state: "waiting" }), question);
	expect(waiting.items).toEqual([question]);
	expect(waiting.status).toBe("waiting");
	const answered = reduce(waiting, { ...question, answer: "Two cycles." });
	expect(answered.items).toEqual([{ ...question, answer: "Two cycles." }]);
	expect(waiting.items).toEqual([question]);
});
	it("tells command proposals from file edits and binds a command to its step", () => {
		const step = { type: "step", id: "c1", tool: "run_shell", target: "iverilog", status: "waiting", thinking: "", call: "", result: "" } as const;
		let state = reduce(initialState(), step);
		state = reduce(state, { type: "proposal", id: "c1", kind: "command", label: "Run command", command: "iverilog -o a a.v", path: "run_shell: iverilog -o a a.v", isNew: true, diff: [], state: "pending" });
		state = reduce(state, { type: "proposal", id: "e1", path: "new.v", isNew: true, diff: [], state: "pending" });
		expect(isCommandProposal(state.items[1]!)).toBe(true);
		expect(pendingCommandFor(state.items, "c1")?.command).toBe("iverilog -o a a.v");
		expect(pendingCommandFor(state.items, "e1")).toBeUndefined();
		expect(pendingEdits(state.items).map((p) => p.path)).toEqual(["new.v"]);
		state = reduce(state, { ...state.items[1]!, state: "accepted" } as never);
		expect(pendingCommandFor(state.items, "c1")).toBeUndefined();
	});

describe("tool call ids reused across turns", () => {
	it("keeps a later turn's step apart from an earlier turn's step with the same id", () => {
		const step = { type: "step", id: "call_0", tool: "compile", target: "a.v", status: "ok", thinking: "", call: "", result: "" } as const;
		let state = reduce(initialState(), { type: "user", id: "u1", text: "one" });
		state = reduce(state, step);
		state = reduce(state, { type: "user", id: "u2", text: "two" });
		state = reduce(state, { ...step, status: "running" });
		state = reduce(state, { ...step, status: "ok", result: "second" });
		expect(state.items.map((item) => item.type)).toEqual(["user", "step", "user", "step"]);
		expect(state.items[3]).toMatchObject({ result: "second" });
		expect(state.items[1]).toMatchObject({ result: "" });
	});
});
