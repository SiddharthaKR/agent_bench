import { describe, expect, it } from "vitest";
import { digest, diffLines, formatMs, headerLines, makeStyle, proposalPrompt, renderEvent, type RenderState } from "../src/bench/render.ts";
import { parseSse } from "../src/bench/transport.ts";
import type { SessionEvent } from "../src/shared/api.ts";

const plain = makeStyle(false);
const step = (over: Partial<Extract<SessionEvent, { type: "step" }>>): SessionEvent => ({ type: "step", id: "s1", tool: "read_file", target: "a.v", status: "ok", thinking: "", call: "", result: "", ms: 42, ...over });
const fresh = (): RenderState => ({ sent: [] });

describe("styling", () => {
	it("uses ANSI only on a terminal", () => {
		expect(makeStyle(true).red("x")).toContain("\u001b[");
		expect(plain.red("x")).toBe("x");
		expect(plain.bold("x")).toBe("x");
	});
});

describe("header", () => {
	it("shows agent, server, model, folder and only the switches that are on", () => {
		const text = headerLines({ agent: "fpga", server: "local", model: "gpt-oss", folder: "/p", mode: "plan", askFirst: true, via: "app", switches: { ipPins: true, compileAfterEdit: false, vivadoLogDigest: true } }, plain).join("\n");
		for (const part of ["agent fpga", "server local", "model gpt-oss", "folder /p", "plan mode", "ask before edits", "IP pins", "Vivado digest"]) expect(text).toContain(part);
		expect(text).not.toContain("compile after edit");
		expect(headerLines({ agent: "a", server: "s", model: "m", folder: "/p", mode: "act", askFirst: false, via: "standalone", switches: {} }, plain).join("\n")).toContain("Harness: none");
	});
});

describe("tool lines", () => {
	it("prints one line with the time when a step ends, and nothing while it runs", () => {
		expect(renderEvent(step({ status: "running", ms: undefined }), fresh(), plain)).toEqual([]);
		expect(renderEvent(step({}), fresh(), plain)).toEqual(["  + read_file a.v  42 ms"]);
		expect(renderEvent(step({ ms: 1500 }), fresh(), plain)).toEqual(["  + read_file a.v  1.5 s"]);
	});
	it("adds a digest under a failed step or a compile, never a dump", () => {
		const log = ["a.v:3: syntax error", ...Array.from({ length: 200 }, (_, i) => `line ${i}`)].join("\n");
		const lines = renderEvent(step({ tool: "compile", status: "error", result: log }), fresh(), plain);
		expect(lines).toHaveLength(2);
		expect(lines[1]).toContain("a.v:3: syntax error (+200 lines)");
		expect(renderEvent(step({ tool: "read_file", result: log }), fresh(), plain)).toHaveLength(1);
	});
	it("formats times and digests", () => {
		expect([formatMs(5), formatMs(1234), formatMs(25_000), formatMs(undefined)]).toEqual(["5 ms", "1.2 s", "25 s", ""]);
		expect(digest("")).toBe("");
		expect(digest("x".repeat(300), 20)).toHaveLength(20);
	});
});

describe("other events", () => {
	it("shows the answer, notes and questions; hides streaming and file events", () => {
		expect(renderEvent({ type: "agent", id: "a", text: "Done.\nTwo files." }, fresh(), plain)).toEqual(["", "Done.", "Two files."]);
		expect(renderEvent({ type: "note", id: "n", text: "Stopped.", tone: "info" }, fresh(), plain)).toEqual(["- Stopped."]);
		expect(renderEvent({ type: "note", id: "n", text: "Loop.", tone: "bad" }, fresh(), plain)).toEqual(["! Loop."]);
		expect(renderEvent({ type: "question", id: "q", question: "Latency?", assumption: "1 cycle", answer: null, pending: true }, fresh(), plain).join("")).toContain("Latency?");
		expect(renderEvent({ type: "stream", kind: "text", delta: "x" }, fresh(), plain)).toEqual([]);
		expect(renderEvent({ type: "file", path: "a.v" }, fresh(), plain)).toEqual([]);
	});
	it("prints a user message only when this terminal did not just send it", () => {
		const state: RenderState = { sent: ["hi"] };
		expect(renderEvent({ type: "user", id: "u", text: "hi" }, state, plain)).toEqual([]);
		expect(renderEvent({ type: "user", id: "u", text: "hi" }, state, plain)).toEqual(["", "> hi"]);
	});
	it("asks for a pending edit only, with y/n/d, and shows changed lines for d", () => {
		const diff = [{ kind: "same" as const, text: "a", line: 1 }, { kind: "del" as const, text: "b", line: 2 }, { kind: "add" as const, text: "c", line: 2 }];
		const pending: SessionEvent = { type: "proposal", id: "p", path: "a.v", isNew: false, diff, state: "pending" };
		expect(renderEvent(pending, fresh(), plain).join("\n")).toContain("[y]es / [n]o / [d]iff");
		expect(renderEvent({ ...pending, state: "accepted" } as SessionEvent, fresh(), plain)).toEqual([]);
		expect(proposalPrompt({ path: "n.v", isNew: true })).toContain("new file n.v");
		const shell = proposalPrompt({ path: "run_shell: echo hi", isNew: true, kind: "command", label: "Run command", command: "echo hi" });
		expect(shell).toMatch(/^Run command: echo hi /);
		expect(shell).not.toContain("Edit");
		expect(diffLines(diff, plain)).toEqual(["- 2: b", "+ 2: c"]);
		expect(diffLines(Array.from({ length: 5 }, (_, i) => ({ kind: "add" as const, text: "x", line: i })), plain, 2)).toHaveLength(3);
	});
});

describe("event stream parsing", () => {
	it("splits events and keeps a half-received one for the next chunk", () => {
		const first = parseSse('data: {"a":1}\n\n: ping\n\ndata: {"b"');
		expect(first.events).toEqual([{ a: 1 }]);
		expect(parseSse(first.rest + ':2}\n\n').events).toEqual([{ b: 2 }]);
	});
});
