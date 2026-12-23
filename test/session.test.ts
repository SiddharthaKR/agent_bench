import { createHash } from "node:crypto";
import { SAVE_REMINDER } from "../src/agent.ts";
import { mkdtemp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { promptLimit, TRIMMED_NOTE_EN } from "../src/context.ts";
import { lineDiff } from "../src/diff.ts";
import { createSession, READ_BEFORE_ANSWER_REMINDER } from "../src/session.ts";
import type { SessionEvent } from "../src/shared/api.ts";
import type { Session } from "../src/shared/engine.ts";
import type { Exec } from "../src/types.ts";

function fakeModel(replies: string[]) {
	const requests: { messages: { role: string; content: string }[] }[] = [];
	const fetchFn = (async (_url: unknown, init?: { body?: unknown }) => {
		requests.push(JSON.parse(String(init?.body)));
		const content = replies[requests.length - 1] ?? "Done.";
		return new Response(JSON.stringify({ choices: [{ message: { content, reasoning: "thinking it over" }, finish_reason: "stop" }], usage: { prompt_tokens: 50, completion_tokens: 5 } }), {
			status: 200,
			headers: { "content-type": "application/json" },
		});
	}) as unknown as typeof fetch;
	return { fetchFn, requests };
}

const okExec: Exec = async () => ({ code: 0, stdout: "", stderr: "", timedOut: false, notFound: false });

/** Resolves when an event matching the test arrives (or already has). */
function until(session: Session, test: (event: SessionEvent) => boolean): Promise<SessionEvent> {
	return new Promise((resolve) => {
		const seen = session.events.find(test);
		if (seen) return resolve(seen);
		const off = session.subscribe((event) => {
			if (!test(event)) return;
			off();
			resolve(event);
		});
	});
}

const idleAfterWork = (session: Session) => {
	let worked = false;
	return until(session, (e) => {
		if (e.type !== "status") return false;
		if (e.state !== "idle") worked = true;
		return worked && e.state === "idle";
	});
};

it("emits and traces MCP startup problems as bad notes", async () => {
	await writeFile(path.join(root, "agents", "fpga", "agent.json"), JSON.stringify({ name: "MCP", tools: [], mcp: [{ name: "docs", command: "missing-mcp-command-123", args: [], enabled: true }] }));
	const session = await open(fakeModel(["Done."]), true);
	expect(session.events).toContainEqual(expect.objectContaining({ type: "note", tone: "bad", text: expect.stringContaining('MCP server "docs" could not start:') }));
}, 30_000);

let root: string;
let workspace: string;

beforeEach(async () => {
	root = await mkdtemp(path.join(os.tmpdir(), "agentbench-session-"));
	workspace = path.join(root, "work");
	await mkdir(path.join(root, "agents", "fpga"), { recursive: true });
	await mkdir(workspace, { recursive: true });
	await writeFile(path.join(root, "agents", "fpga", "agent.json"), JSON.stringify({ name: "FPGA agent", tools: ["read_file", "write_file", "replace_lines", "compile", "run_sim"] }));
	await writeFile(path.join(root, "agents", "fpga", "prompt.md"), "You are an FPGA engineer.\n");
});

afterEach(async () => {
	await rm(root, { recursive: true, force: true });
});

function open(model: ReturnType<typeof fakeModel>, askFirst: boolean, exec: Exec = okExec, vivadoRoot?: string, compileAfterEdit?: boolean, verifyAfterEdit = false) {
	return createSession({
		id: "s1",
		vivadoRoot,
		agentDir: path.join(root, "agents", "fpga"),
		workspace,
		server: { baseUrl: "http://fake/v1", model: "fake" },
		commands: { compile: ["iverilog"], simulate: ["vvp"] },
		runsDir: path.join(root, "runs"),
		askFirst,
		verifyAfterEdit,
		compileAfterEdit,
		exec,
		fetchFn: model.fetchFn,
	});
}

const WRITE = "I will create the file.\n@tool write_file\npath: a.v\n---\nmodule a;\nendmodule\n@end";

describe("session", () => {
	it("gives the chat the web tools when the search connector is on", async () => {
		await writeFile(path.join(root, "agents", "fpga", "agent.json"), JSON.stringify({ name: "FPGA agent", tools: ["read_file", "web_search", "web_fetch"] }));
		const model = fakeModel(["Done."]);
		const session = await createSession({
			id: "web-on",
			agentDir: path.join(root, "agents", "fpga"),
			workspace,
			server: { baseUrl: "http://fake/v1", model: "fake" },
			commands: { compile: [], simulate: [] },
			runsDir: path.join(root, "runs"),
			askFirst: false,
			exec: okExec,
			fetchFn: model.fetchFn,
			connectors: { searxng: { enabled: true, url: "http://search.test" }, webFetch: { enabled: true } },
		});
		const done = idleAfterWork(session);
		session.send("Can you search the web?");
		await done;
		const system = String(model.requests[0]!.messages[0]!.content);
		expect(system).toContain("- web_search:");
		expect(system).toContain("- web_fetch:");
		expect(system).toContain("You can search the internet");
	});

	it("adds detected project context only when the setting is enabled", async () => {
		await writeFile(path.join(workspace, "package.json"), JSON.stringify({ scripts: { test: "vitest run" } }));
		await writeFile(path.join(workspace, "feature.ts"), "export const feature = true;\n");
		await writeFile(path.join(workspace, "top.v"), "module alpha; endmodule\n");
		const enabledModel = fakeModel(["Done."]);
		const enabled = await createSession({
			id: "context-on",
			agentDir: path.join(root, "agents", "fpga"),
			workspace,
			server: { baseUrl: "http://fake/v1", model: "fake" },
			commands: { compile: [], simulate: [] },
			runsDir: path.join(root, "runs"),
			askFirst: false,
			projectContext: true,
			exec: okExec,
			fetchFn: enabledModel.fetchFn,
		});
		const enabledDone = idleAfterWork(enabled);
		enabled.send("Inspect the project.");
		await enabledDone;
		expect(enabledModel.requests[0]!.messages[0]!.content).toContain("## Project profile (detected automatically)");
		await writeFile(path.join(workspace, "top.v"), "module beta; endmodule\n");
		const refreshedDone = idleAfterWork(enabled);
		enabled.send("Inspect the updated project.");
		await refreshedDone;
		expect(enabledModel.requests.at(-1)!.messages[0]!.content).toContain("top: beta");
		expect(enabledModel.requests.at(-1)!.messages[0]!.content).not.toContain("top: alpha");
		enabled.close();

		const disabledModel = fakeModel(["Done."]);
		const disabled = await createSession({
			id: "context-off",
			agentDir: path.join(root, "agents", "fpga"),
			workspace,
			server: { baseUrl: "http://fake/v1", model: "fake" },
			commands: { compile: [], simulate: [] },
			runsDir: path.join(root, "runs"),
			askFirst: false,
			projectContext: false,
			exec: okExec,
			fetchFn: disabledModel.fetchFn,
		});
		const disabledDone = idleAfterWork(disabled);
		disabled.send("Inspect the project.");
		await disabledDone;
		expect(disabledModel.requests[0]!.messages[0]!.content).not.toContain("## Project profile (detected automatically)");
	});

	it("reminds once to verify a source edit and accepts a successful test command", async () => {
		await writeFile(path.join(root, "agents", "fpga", "agent.json"), JSON.stringify({ name: "Coder", tools: ["write_file", "compile"] }));
		const model = fakeModel([
			WRITE,
			"Done.",
			"@tool compile\nfiles: a.v\n@end",
			"Verified.",
		]);
		const session = await createSession({
			id: "verify",
			agentDir: path.join(root, "agents", "fpga"),
			workspace,
			server: { baseUrl: "http://fake/v1", model: "fake" },
			commands: { compile: ["iverilog"], simulate: [] },
			runsDir: path.join(root, "runs"),
			askFirst: false,
			verifyAfterEdit: true,
			exec: okExec,
			fetchFn: model.fetchFn,
		});
		const done = idleAfterWork(session);
		session.send("Create and verify it.");
		await done;
		expect(model.requests).toHaveLength(4);
		expect(model.requests[2]!.messages.at(-1)!.content).toContain("no successful check ran");
		// No simulator is configured, so simulation stays required and unrun: the honest verdict is incomplete, not verified.
		expect(session.events).toContainEqual(expect.objectContaining({ type: "walkthrough", verification: "incomplete" }));
	});

	it("reminds once when only a compile followed an RTL edit, naming the missing simulation", async () => {
		const model = fakeModel([WRITE, "@tool compile\nfiles: a.v\n@end", "Done.", "Done again."]);
		const session = await open(model, false, okExec, undefined, false, true);
		const done = idleAfterWork(session);
		session.send("Create it.");
		await done;
		const reminders = model.requests.at(-1)!.messages.filter((m, i) => i > 0 && m.role === "user" && /simulation/i.test(m.content));
		expect(model.requests).toHaveLength(4);
		expect(reminders).toHaveLength(1);
		expect(reminders[0]!.content).toMatch(/simulation/i);
		const walkthroughs = session.events.filter((e) => e.type === "walkthrough");
		expect(walkthroughs).toHaveLength(1);
		expect(walkthroughs[0]).toMatchObject({ verification: "incomplete" });
	});

	// RFSoC board t04 c7880aa4-s1: the one reminder fired before the compile; after it, simulation was still missing, and the
	// answer said no bench was run. With tb_skeleton and run_sim available, a second reminder names a ready bench.
	it("reminds again when only simulation is left, naming a ready bench for the edited design", async () => {
		await writeFile(path.join(root, "agents", "fpga", "agent.json"), JSON.stringify({ name: "FPGA agent", tools: ["read_file", "write_file", "compile", "run_sim", "tb_skeleton", "tb_checks"] }));
		await mkdir(path.join(workspace, "rtl"), { recursive: true });
		const write = "@tool write_file\npath: rtl/ff.v\n---\nmodule ff(input clk, input clear, output reg q);\nendmodule\n@end";
		const model = fakeModel([write, "Done.", "@tool compile\nfiles: rtl/ff.v\n@end", "Compiled.", "Done again."]);
		const session = await open(model, false, okExec, undefined, false, true);
		const done = idleAfterWork(session);
		session.send("Add a clear input to rtl/ff.v.");
		await done;
		const reminders = model.requests.at(-1)!.messages.filter((m, i) => i > 0 && m.role === "user" && /has not run|no successful check/i.test(m.content));
		expect(reminders).toHaveLength(2);
		expect(reminders[1]!.content).toContain("Required simulation has not run after the last edit.");
		expect(reminders[1]!.content).toContain("@tool tb_skeleton\ndesign: rtl/ff.v\npath: rtl/tb_ff_check.sv\n@end");
		expect(model.requests).toHaveLength(5);
	});

	it("does not remind after compile and run_sim both passed", async () => {
		const model = fakeModel([WRITE, "@tool compile\nfiles: a.v\n@end", "@tool run_sim\nfiles: a.v\n@end", "Verified."]);
		const passExec: Exec = async () => ({ code: 0, stdout: "PASS: 4 checks\n", stderr: "", timedOut: false, notFound: false });
		const session = await open(model, false, passExec, undefined, false, true);
		const done = idleAfterWork(session);
		session.send("Create it.");
		await done;
		expect(model.requests).toHaveLength(4);
		expect(session.events).toContainEqual(expect.objectContaining({ type: "walkthrough", verification: "passed" }));
	});

	it("does not remind an agent without write tools", async () => {
		await writeFile(path.join(root, "agents", "fpga", "agent.json"), JSON.stringify({ name: "Read only", tools: ["read_file"] }));
		const model = fakeModel(["module a; endmodule"]);
		const session = await open(model, false);
		const done = idleAfterWork(session);
		session.send("Explain");
		await done;
		expect(model.requests).toHaveLength(1);
	});


	it("asks once to read the referenced project file before answering a question about it", async () => {
		await writeFile(path.join(workspace, "a.v"), "module a;\nendmodule\n");
		const model = fakeModel(["It takes effect at the next period start in a.v.", "@tool read_file\npath: a.v\n@end", "After reading a.v: next period."]);
		const session = await open(model, false);
		const done = idleAfterWork(session);
		session.send("When does duty take effect in a.v? Do not change any files.");
		await done;
		expect(model.requests).toHaveLength(3);
		const reminder = model.requests[1]!.messages.at(-1)!;
		expect(reminder.role).toBe("user");
		expect(reminder.content).toMatch(/read_file/);
		expect(model.requests[1]!.messages.some(m => m.role === "assistant" && m.content.includes("It takes effect at the next period start"))).toBe(false);
		expect(session.events.filter((e) => e.type === "agent").map((e) => (e as { text: string }).text)).toEqual(["After reading a.v: next period."]);
	});

	it("does not ask for a read when the turn already read the file or names no project file", async () => {
		await writeFile(path.join(workspace, "a.v"), "module a;\nendmodule\n");
		const read = fakeModel(["@tool read_file\npath: a.v\n@end", "Answer about a.v."]);
		const s1 = await open(read, false);
		const d1 = idleAfterWork(s1);
		s1.send("What does a.v do?");
		await d1;
		expect(read.requests).toHaveLength(2);
		const plain = fakeModel(["Pipelining adds latency."]);
		const s2 = await open(plain, false);
		const d2 = idleAfterWork(s2);
		s2.send("What is pipelining?");
		await d2;
		expect(plain.requests).toHaveLength(1);
	});

	it("compacts context above 85%, keeps full history in snapshot, and handles manual compact and failure", async () => {
		const model = fakeModel(["Done 1.", "Done 2.", "Done 3.", "Done 4."]);
		let summaryCalls = 0;
		const session = await createSession({
			id: "s-compact",
			agentDir: path.join(root, "agents", "fpga"),
			workspace,
			server: { baseUrl: "http://fake/v1", model: "fake", contextTokens: 160 },
			commands: { compile: ["iverilog"], simulate: ["vvp"] },
			runsDir: path.join(root, "runs"),
			askFirst: false,
			exec: okExec,
			fetchFn: model.fetchFn,
			summarizer: async () => {
				summaryCalls++;
				return "Goal: build\nDecisions: none\nFiles changed: none\nOpen problems: none";
			},
		});
		for (const msg of ["First task", "Middle " + "a".repeat(400), "Turn 3", "Turn 4"]) {
			const done = idleAfterWork(session);
			session.send(msg);
			await done;
		}
		// Full history stays in snapshot.
		expect(session.snapshot().messages.length).toBeGreaterThanOrEqual(8);
		expect(summaryCalls).toBeGreaterThanOrEqual(1);
		expect(session.events).toContainEqual(expect.objectContaining({
			type: "note",
			text: expect.stringMatching(/^Context compacted: \d+ → \d+ tokens$/),
		}));

		const beforeCount = summaryCalls;
		await session.compact();
		expect(summaryCalls).toBe(beforeCount + 1);
	});

	it("falls back and emits a note when compaction fails", async () => {
		const model = fakeModel(["Done 1.", "Done 2.", "Done 3.", "Done 4."]);
		const session = await createSession({
			id: "s-compact-fail",
			agentDir: path.join(root, "agents", "fpga"),
			workspace,
			server: { baseUrl: "http://fake/v1", model: "fake", contextTokens: 160 },
			commands: { compile: ["iverilog"], simulate: ["vvp"] },
			runsDir: path.join(root, "runs"),
			askFirst: false,
			exec: okExec,
			fetchFn: model.fetchFn,
			summarizer: async () => { throw new Error("Summary failed"); },
		});
		for (const msg of ["First task", "Middle " + "a".repeat(400), "Turn 3", "Turn 4"]) {
			const done = idleAfterWork(session);
			session.send(msg);
			await done;
		}
		expect(session.events).toContainEqual(expect.objectContaining({
			type: "note",
			tone: "bad",
			text: expect.stringContaining("Context compaction failed"),
		}));
	});

	it("shows why compaction failed and does not retry the summary on every turn", async () => {
		const model = fakeModel(Array.from({ length: 8 }, (_, i) => `Done ${i}.`));
		let calls = 0;
		const session = await createSession({
			id: "s-compact-fail-once",
			agentDir: path.join(root, "agents", "fpga"),
			workspace,
			server: { baseUrl: "http://fake/v1", model: "fake", contextTokens: 160 },
			commands: { compile: ["iverilog"], simulate: ["vvp"] },
			runsDir: path.join(root, "runs"),
			askFirst: false,
			exec: okExec,
			fetchFn: model.fetchFn,
			summarizer: async () => { calls++; throw new Error("Model server answered 400: context exceeded"); },
		});
		for (const msg of ["First task", "Middle " + "a".repeat(400), "Turn 3", "Turn 4", "Turn 5"]) {
			const done = idleAfterWork(session);
			session.send(msg);
			await done;
		}
		const failures = session.events.filter((e) => e.type === "note" && e.text.includes("Context compaction failed"));
		expect(failures.length).toBeGreaterThanOrEqual(1);
		expect(failures[0]).toMatchObject({ tone: "bad", details: expect.stringContaining("400: context exceeded") });
		expect(calls).toBe(1);
		expect(failures.length).toBe(1);
	});

	it("shows the repaired range edit in its proposal", async () => {
		await writeFile(path.join(root, "agents", "fpga", "agent.json"), JSON.stringify({ name: "Writer", tools: ["replace_lines"], smallFileLines: 0 }));
		await writeFile(path.join(workspace, "a.v"), "/*\ncomment\n*/\nold\n");
		const model = fakeModel(["@tool replace_lines\npath: a.v\nfrom: 4\nto: 4\n---\nlocalparam X = 14'sd-8192;\n@end", "module a; endmodule"]);
		const session = await open(model, true);
		const done = idleAfterWork(session);
		session.send("Work");
		const proposal = await until(session, (event) => event.type === "proposal") as Extract<SessionEvent, { type: "proposal" }>;
		expect(proposal.diff).toContainEqual(expect.objectContaining({ kind: "add", text: "localparam X = -8192;" }));
		session.resolve(proposal.id, true);
		await done;
		expect(model.requests).toHaveLength(2);
		expect(await readFile(path.join(workspace, "a.v"), "utf8")).toContain("localparam X = -8192;");
	});
	describe("REL2-QA12 the approved edit is the applied edit", () => {
		const replaceIndented = "@tool replace_lines\npath: a.v\nfrom: 2\nto: 2\n---\nwire y;\n@end";
		beforeEach(async () => {
			await writeFile(path.join(root, "agents", "fpga", "agent.json"), JSON.stringify({ name: "Writer", tools: ["replace_lines"], smallFileLines: 0 }));
			await writeFile(path.join(workspace, "a.v"), "module a;\n\t\twire x;\nendmodule\n");
		});

		it("writes exactly the previewed indentation, and the checkpoint restores the exact original", async () => {
			const model = fakeModel([replaceIndented, "Renamed."]);
			const session = await open(model, true);
			const done = idleAfterWork(session);
			session.send("Rename x to y.");
			const proposal = (await until(session, (e) => e.type === "proposal" && e.state === "pending")) as Extract<SessionEvent, { type: "proposal" }>;
			expect(proposal.diff).toContainEqual(expect.objectContaining({ kind: "add", text: "\t\twire y;" }));
			session.resolve(proposal.id, true);
			await done;
			expect(await readFile(path.join(workspace, "a.v"), "utf8")).toBe("module a;\n\t\twire y;\nendmodule\n");
			const restored = await session.restoreCheckpoint!(1, "files");
			expect(restored.skipped).toEqual([]);
			expect(await readFile(path.join(workspace, "a.v"), "utf8")).toBe("module a;\n\t\twire x;\nendmodule\n");
		});

		it("does not write when the file changed while approval was pending, and records no successful edit", async () => {
			const model = fakeModel([replaceIndented, "I will read it again."]);
			const session = await open(model, true);
			const done = idleAfterWork(session);
			session.send("Rename x to y.");
			const proposal = (await until(session, (e) => e.type === "proposal" && e.state === "pending")) as Extract<SessionEvent, { type: "proposal" }>;
			const external = "module a;\n\t\twire x; // edited by the user\n\t\twire z;\nendmodule\n";
			await writeFile(path.join(workspace, "a.v"), external);
			session.resolve(proposal.id, true);
			await done;
			expect(await readFile(path.join(workspace, "a.v"), "utf8")).toBe(external);
			const step = session.events.find((e) => e.type === "step") as Extract<SessionEvent, { type: "step" }>;
			expect(step.status).not.toBe("ok");
			expect(session.events.some((e) => e.type === "file")).toBe(false);
			const card = session.events.find((e) => e.type === "proposal") as Extract<SessionEvent, { type: "proposal" }>;
			expect(card.state).toBe("rejected");
			expect(model.requests[1]!.messages.at(-1)!.content).toMatch(/changed while .*approval/i);
		});
	});

	it("tells the model which folder is open", async () => {
		const model = fakeModel(["Hello."]);
		const session = await open(model, false);
		const done = idleAfterWork(session);
		session.send("Where are we?");
		await done;
		const system = String(model.requests[0]!.messages[0]!.content);
		expect(system).toContain(`The user has this folder open: ${path.resolve(workspace)}`);
	});
	it("approves a write in a later turn, and closes a card that nothing waits on", async () => {
		const model = fakeModel(["@tool write_file\npath: a.v\n---\nmodule a; endmodule\n@end", "Done.", "@tool write_file\npath: b.v\n---\nmodule b; endmodule\n@end", "Done."]);
		const session = await open(model, true);
		const proposals = () => session.events.filter((e): e is Extract<SessionEvent, { type: "proposal" }> => e.type === "proposal");
		let done = idleAfterWork(session);
		session.send("Write a");
		const first = await until(session, (event) => event.type === "proposal" && event.state === "pending") as Extract<SessionEvent, { type: "proposal" }>;
		expect(session.resolve(first.id, true)).toBe(true);
		await done;
		done = idleAfterWork(session);
		session.send("Write b");
		const second = await until(session, (event) => event.type === "proposal" && event.state === "pending" && event.path === "b.v") as Extract<SessionEvent, { type: "proposal" }>;
		// Each change has its own id, so approving one can never land on another.
		expect(second.id).not.toBe(first.id);
		expect(session.resolve(second.id, true)).toBe(true);
		await done;
		expect(await readFile(path.join(workspace, "b.v"), "utf8")).toBe("module b; endmodule\n");
		expect(proposals().map((p) => p.state)).toEqual(["accepted", "accepted"]);
		// A click on something nothing waits on is reported, not silently dropped.
		expect(session.resolve("call_gone", true)).toBe(false);
	});
	it("reminds once when code is unsaved", async () => {
		const code = "```verilog\nmodule a; endmodule\n```";
		const model = fakeModel([code, code]);
		const session = await open(model, false);
		const done = idleAfterWork(session);
		session.send("Work");
		await done;
		expect(model.requests).toHaveLength(2);
		expect(model.requests[1]!.messages.at(-1)!.content).toBe(SAVE_REMINDER);
	});

	// REL3-A6 harness 3, from l-oss10/11/12: the Agent read the RTL and named the bug, but quoting the faulty line drew the
	// save reminder, the model then tried a write the user had ruled out, and the answer became "which file should I modify?".
	const fifo = "module sync_fifo;\n\tassign full = (wr_ptr - rd_ptr) >= DEPTH - 1;\nendmodule\n";
	const diagnosis = "The full flag is computed as\n\n```systemverilog\nassign full = (wr_ptr - rd_ptr) >= DEPTH - 1;\n```\n\nso it rises at 15 words, one early (hw/rtl/sync_fifo.sv line 2).";
	it.each([
		["English", "sync_fifo seems to accept only 15 words before full. Investigate why; do not edit anything."],
		["Japanese", "sync_fifo は full になる前に 15 ワードしか受け付けないようです。原因を調べてください。何も変更しないでください。"],
	])("answers a diagnosis-only request with its file-backed finding, without a save reminder (%s)", async (_locale, request) => {
		await mkdir(path.join(workspace, "hw", "rtl"), { recursive: true });
		await writeFile(path.join(workspace, "hw", "rtl", "sync_fifo.sv"), fifo);
		const model = fakeModel(["@tool read_file\npath: hw/rtl/sync_fifo.sv\n@end", diagnosis, "@tool write_file\npath: hw/rtl/sync_fifo.sv\n---\nmodule sync_fifo; endmodule\n@end"]);
		const session = await open(model, true);
		// As in the trials, the user declines any edit offered on a diagnosis-only request.
		session.subscribe((event) => { if (event.type === "proposal" && event.state === "pending") session.resolve(event.id, false); });
		const done = idleAfterWork(session);
		session.send(request);
		await done;
		expect(model.requests).toHaveLength(2);
		expect(JSON.stringify(model.requests)).not.toContain("nothing is saved");
		const steps = session.events.filter((e) => e.type === "step");
		expect(steps.map((e) => (e as { tool: string }).tool)).toEqual(["read_file"]);
		// REL3-A6/J3: the step records the revision the read saw, for a later handoff.
		expect(steps[0]).toMatchObject({ status: "ok", target: "hw/rtl/sync_fifo.sv", revision: { path: "hw/rtl/sync_fifo.sv", sha256: createHash("sha256").update(fifo).digest("hex") } });
		expect(session.events.filter((e) => e.type === "agent").at(-1)).toMatchObject({ text: diagnosis });
		expect(session.events.some((e) => e.type === "proposal")).toBe(false);
		expect(await readFile(path.join(workspace, "hw", "rtl", "sync_fifo.sv"), "utf8")).toBe(fifo);
	});
	// REL3-A6 / C1 #3, from the Qwen3 LM4 probe: on the second turn's third request the history kept the session's first
	// question and dropped the current one (the system prompt was counted twice), so the model answered the first again.
	it.each([
		["English", "In one sentence, what does a FIFO do?", "What value is PROBE_SEED set to? Read the file."],
		["Japanese", "同期 FIFO とは何か、一文で答えてください。", "PROBE_SEED はいくつに設定されていますか？ファイルを読んで確認してください。"],
	])("keeps the current request in every request of a later turn (%s)", async (_locale, first, second) => {
		await writeFile(path.join(root, "agents", "fpga", "prompt.md"), "You are an FPGA engineer.\n" + "Read the file before you answer.\n".repeat(190));
		const model = fakeModel(["A FIFO stores data in order.", "@tool read_file\npath: FIFO RTL\n@end", "@tool read_file\npath: FIFO.v\n@end", "Done."]);
		const session = await createSession({ id: "s1", agentDir: path.join(root, "agents", "fpga"), workspace, server: { baseUrl: "http://fake/v1", model: "fake", contextTokens: 4096 }, commands: { compile: [], simulate: [] }, runsDir: path.join(root, "runs"), askFirst: true, exec: okExec, fetchFn: model.fetchFn });
		for (const text of [first, second]) {
			const done = idleAfterWork(session);
			session.send(text);
			await done;
		}
		expect(model.requests).toHaveLength(4);
		for (const request of model.requests.slice(1)) expect(request.messages.map((m) => m.content)).toContain(second);
		expect(model.requests[3]!.messages.map((m) => m.content)).toContain("A FIFO stores data in order.");
	});
	// REL3-A6 / C1, from the Qwen3 LM4 follow-up probe: "Which output ports does sync_fifo have?" was answered from memory
	// with an invented data_out port. The question names the module, not its file, so the read reminder never came.
	describe("read before answering", () => {
		const ports = "module sync_fifo (input logic clk, output logic [7:0] rd_data, output logic full, output logic empty);\nendmodule\n";
		const ask = async (question: string, replies: string[]) => {
			await mkdir(path.join(workspace, "hw", "rtl"), { recursive: true });
			await writeFile(path.join(workspace, "hw", "rtl", "sync_fifo.sv"), ports);
			const model = fakeModel(replies);
			const session = await open(model, true);
			const done = idleAfterWork(session);
			session.send(question);
			await done;
			return { model, reminded: JSON.stringify(model.requests).includes(READ_BEFORE_ANSWER_REMINDER) };
		};
		it("reminds an answer to a question that names a project file", async () => {
			expect((await ask("What does hw/rtl/sync_fifo.sv output?", ["It outputs data_out.", "Done."])).reminded).toBe(true);
		});
		it.each([
			["English", "Which output ports does sync_fifo have?", "sync_fifo has full, empty and data_out."],
			["Japanese", "sync_fifo の出力ポートは何ですか？", "sync_fifo の出力は full、empty、data_out です。"],
		])("reminds an answer about a project module that read nothing this turn (%s)", async (_locale, question, guess) => {
			const { model, reminded } = await ask(question, [guess, "@tool read_file\npath: hw/rtl/sync_fifo.sv\n@end", "rd_data, full and empty."]);
			expect(reminded).toBe(true);
			expect(model.requests).toHaveLength(3);
		});
		// REL3-A6 Qwen3 LM4 probe at 18fc69f: the Japanese Work feed showed this model-directed reminder in English.
		it.each([
			["English", undefined, READ_BEFORE_ANSWER_REMINDER],
			["Japanese", "ja" as const, "回答がプロジェクトのファイルを読まずに書かれていたため、ファイルを読んでから答えるようモデルに求めました。"],
		])("shows the read reminder in the session's language (%s); the model still gets the instruction", async (_locale, responseLanguage, shown) => {
			await mkdir(path.join(workspace, "hw", "rtl"), { recursive: true });
			await writeFile(path.join(workspace, "hw", "rtl", "sync_fifo.sv"), ports);
			const model = fakeModel(["sync_fifo has data_out.", "@tool read_file\npath: hw/rtl/sync_fifo.sv\n@end", "rd_data, full and empty."]);
			const session = await createSession({ id: "s1", agentDir: path.join(root, "agents", "fpga"), workspace, server: { baseUrl: "http://fake/v1", model: "fake" }, commands: { compile: [], simulate: [] }, runsDir: path.join(root, "runs"), askFirst: true, exec: okExec, fetchFn: model.fetchFn, ...(responseLanguage ? { responseLanguage } : {}) });
			const done = idleAfterWork(session);
			session.send("Which output ports does sync_fifo have?");
			await done;
			expect(String(model.requests[1]!.messages.at(-1)!.content)).toContain(READ_BEFORE_ANSWER_REMINDER);
			expect(session.events.filter((e) => e.type === "note").map((e) => (e as { text: string }).text)).toContain(shown);
		});
		// RFSoC board t01: "Where are the LMK and LMX clocks set up?" was answered with no tool call, citing an invented
		// hw/clocks/lmk.bd path; the reminder only knew files that exist and a fixed list of extensions.
		it.each([
			["English", "Where are the reference clocks set up, and which frequencies can I choose?", "They are set in `hw/clocks/lmk.bd`; see hw/clocks/lmk.tcl for the choices."],
			["Japanese", "リファレンスクロックはどこで設定されていますか？", "`hw/clocks/lmk.bd` で設定されています。"],
		])("reminds an answer that names a path inside the project without reading anything (%s)", async (_locale, question, guess) => {
			const { model, reminded } = await ask(question, [guess, "@tool read_file\npath: hw/rtl/sync_fifo.sv\n@end", "Not found in the files I read."]);
			expect(reminded).toBe(true);
			expect(model.requests).toHaveLength(3);
		});
		it("leaves a path outside the project, such as a URL or a general folder name, alone", async () => {
			expect((await ask("Where does Vivado keep its logs?", ["Usually in ~/.Xilinx/Vivado or the run folder, see https://docs.amd.com/r/en-US/ug835."])).reminded).toBe(false);
		});
		it("leaves an answer that read the module, or names none, alone", async () => {
			expect((await ask("Which output ports does sync_fifo have?", ["@tool read_file\npath: hw/rtl/sync_fifo.sv\n@end", "rd_data, full and empty."])).reminded).toBe(false);
			expect((await ask("What does a FIFO do?", ["It stores data in order."])).reminded).toBe(false);
		});
	});

	it("still reminds a repair request that leaves its fix only in the reply", async () => {
		await mkdir(path.join(workspace, "hw", "rtl"), { recursive: true });
		await writeFile(path.join(workspace, "hw", "rtl", "sync_fifo.sv"), fifo);
		const model = fakeModel(["@tool read_file\npath: hw/rtl/sync_fifo.sv\n@end", diagnosis]);
		const session = await open(model, false);
		const done = idleAfterWork(session);
		session.send("Fix the full flag in hw/rtl/sync_fifo.sv.");
		await done;
		expect(model.requests[2]!.messages.at(-1)!.content).toBe(SAVE_REMINDER);
	});

	it("shows the save reminder in Japanese in a Japanese session; the model still gets the instruction", async () => {
		await mkdir(path.join(workspace, "hw", "rtl"), { recursive: true });
		await writeFile(path.join(workspace, "hw", "rtl", "sync_fifo.sv"), fifo);
		const model = fakeModel(["@tool read_file\npath: hw/rtl/sync_fifo.sv\n@end", diagnosis]);
		const session = await createSession({ id: "s1", agentDir: path.join(root, "agents", "fpga"), workspace, server: { baseUrl: "http://fake/v1", model: "fake" }, commands: { compile: ["iverilog"], simulate: ["vvp"] }, runsDir: path.join(root, "runs"), askFirst: false, exec: okExec, fetchFn: model.fetchFn, responseLanguage: "ja" });
		const done = idleAfterWork(session);
		session.send("hw/rtl/sync_fifo.sv の full フラグを修正してください。");
		await done;
		expect(model.requests[2]!.messages.at(-1)!.content).toBe(SAVE_REMINDER);
		const notes = session.events.filter((e) => e.type === "note").map((e) => (e as { text: string }).text);
		expect(notes).toContain("返信にコードがありますが保存されていないため、保存してテストするようモデルに求めました。");
		expect(notes).not.toContain(SAVE_REMINDER);
	});

	it("proposes repaired Verilog before approval", async () => {
		const model = fakeModel(["@tool write_file\npath: a.v\n---\nlocalparam X = 14'sd-8192;\n@end", "Done."]);
		const session = await open(model, true);
		const done = idleAfterWork(session);
		session.send("Work");
		const proposal = await until(session, (event) => event.type === "proposal") as Extract<SessionEvent, { type: "proposal" }>;
		expect(proposal.diff).toContainEqual(expect.objectContaining({ kind: "add", text: "localparam X = -8192;" }));
		session.resolve(proposal.id, true);
		await done;
		expect(await readFile(path.join(workspace, "a.v"), "utf8")).toBe("localparam X = -8192;\n");
		expect(model.requests[1]!.messages.at(-1)!.content).toContain("Fixed 1 constant(s)");
	});
	it.each([true, false])("never proposes a protected edit (ask first: %s)", async (askFirst) => {
		await writeFile(path.join(workspace, "a.v"), "given\n");
		const model = fakeModel([WRITE, "Done."]);
		const session = await createSession({ id: "protected", agentDir: path.join(root, "agents", "fpga"), workspace, server: { baseUrl: "http://fake/v1", model: "fake" }, commands: { compile: [], simulate: [] }, runsDir: path.join(root, "runs"), askFirst, protect: ["a.v"], fetchFn: model.fetchFn });
		const done = idleAfterWork(session);
		session.send("Work");
		await done;
		expect(session.events.some((event) => event.type === "proposal")).toBe(false);
		expect(model.requests[1]!.messages.at(-1)!.content).toContain("a.v is given and must not be changed.");
		expect(await readFile(path.join(workspace, "a.v"), "utf8")).toBe("given\n");
	});
	async function configureSubagent() {
		await writeFile(path.join(root, "agents", "fpga", "agent.json"), JSON.stringify({ name: "FPGA agent", tools: ["read_file"], subagents: ["helper"] }));
		const dir = path.join(root, "agents", "helper");
		await mkdir(dir);
		await writeFile(path.join(dir, "agent.json"), JSON.stringify({ name: "Helper", tools: ["write_file"] }));
		await writeFile(path.join(dir, "prompt.md"), "Write the requested file.");
	}

	it("approves delegation once and forwards child progress as notes", async () => {
		await configureSubagent();
		const model = fakeModel(["@tool ask_agent\nagent: helper\n---\nCreate a.v\n@end", WRITE, "Created it.", "Done."]);
		const session = await open(model, true);
		const done = idleAfterWork(session);
		session.send("Delegate it.");
		const proposal = await until(session, (event) => event.type === "proposal" && event.state === "pending") as Extract<SessionEvent, { type: "proposal" }>;
		expect(proposal).toMatchObject({ path: "ask_agent: helper", isNew: true, diff: [{ kind: "add", text: "Create a.v", line: 1 }] });
		expect(model.requests).toHaveLength(1);
		session.resolve(proposal.id, true);
		await done;
		expect(session.events.filter((event) => event.type === "proposal")).toHaveLength(1);
		expect(session.events.some((event) => event.type === "note" && event.tone === "info" && event.text.startsWith("  helper") && event.text.includes("write_file"))).toBe(true);
		expect(session.events.some((event) => event.type === "file" && event.path.startsWith("ask_agent:"))).toBe(false);
		expect(await readFile(path.join(workspace, "a.v"), "utf8")).toContain("module a;");
		expect(model.requests.at(-1)!.messages.at(-1)!.content).toContain("Helper finished: Created it.");
	});

	it("rejects delegation before starting the child", async () => {
		await configureSubagent();
		const model = fakeModel(["@tool ask_agent\nagent: helper\n---\nCreate a.v\n@end", "Understood."]);
		const session = await open(model, true);
		const done = idleAfterWork(session);
		session.send("Delegate it.");
		const proposal = await until(session, (event) => event.type === "proposal" && event.state === "pending") as Extract<SessionEvent, { type: "proposal" }>;
		session.resolve(proposal.id, false);
		await done;
		expect(model.requests).toHaveLength(2);
		expect(model.requests[1]!.messages.at(-1)!.content).toContain("rejected");
		await expect(stat(path.join(workspace, "a.v"))).rejects.toThrow();
	});

	it("runs delegation without an approval proposal when asking is off", async () => {
		await configureSubagent();
		const model = fakeModel(["@tool ask_agent\nagent: helper\n---\nInspect it\n@end", "Looks fine.", "Done."]);
		const session = await open(model, false);
		const done = idleAfterWork(session);
		session.send("Delegate it.");
		await done;
		expect(session.events.some((event) => event.type === "proposal")).toBe(false);
		expect(model.requests.at(-1)!.messages.at(-1)!.content).toContain("Helper finished: Looks fine.");
	});

	it("stops a delegated model request when the session is stopped", async () => {
		await configureSubagent();
		let started!: () => void;
		const childStarted = new Promise<void>((resolve) => { started = resolve; });
		let aborted = false;
		let calls = 0;
		const fetchFn: typeof fetch = async (_url, init) => {
			init?.signal?.throwIfAborted();
			if (++calls === 1) return new Response(JSON.stringify({ choices: [{ message: { content: "@tool ask_agent\nagent: helper\n---\nWait\n@end" }, finish_reason: "stop" }] }), { headers: { "content-type": "application/json" } });
			return new Promise<Response>((_resolve, reject) => {
				started();
				init?.signal?.addEventListener("abort", () => { aborted = true; reject(new Error("Stopped")); }, { once: true });
			});
		};
		const session = await open({ fetchFn, requests: [] }, false);
		const done = idleAfterWork(session);
		session.send("Delegate it.");
		await childStarted;
		session.stop();
		await done;
		expect(aborted).toBe(true);
	});
	it("appends unchanged check hints to both the model result and session event", async () => {
		await writeFile(path.join(workspace, "a.v"), "module a endmodule\n");
		const model = fakeModel([
			"@tool compile\nfiles: a.v\n@end", "@tool read_file\npath: a.v\n@end",
			"@tool compile\nfiles: a.v\n@end", "@tool read_file\npath: a.v\nfrom: 1\n@end",
			"@tool compile\nfiles: a.v\n@end", "Done.",
		]);
		const exec: Exec = async () => ({ code: 1, stderr: "a.v:1: syntax error", stdout: "", timedOut: false, notFound: false });
		const session = await open(model, false, exec);
		const done = idleAfterWork(session);
		session.send("Fix it.");
		await done;
		expect(model.requests[5]!.messages.at(-1)!.content).toContain("Same result 3 times.");
		expect(session.events.some((event) => event.type === "step" && event.result.includes("Same result 3 times."))).toBe(true);
	});

	it("sends session history whole while it fits, trims only what does not fit, and never when disabled (RV3)", async () => {
		// Small: six reads fit the default window, so nothing is trimmed by age.
		await writeFile(path.join(workspace, "short.md"), "one\ntwo\nthree\n" + "x".repeat(600));
		// Large: six reads of a 100-line file, 60 characters a line, do not fit an 8000-token window.
		await writeFile(path.join(workspace, "long.md"), Array.from({ length: 100 }, (_, i) => `line ${i} ${"y".repeat(50)}`).join("\n"));
		const reads = (file: string) => Array.from({ length: 6 }, (_, index) => `@tool read_file\npath: ${file}\nfrom: ${index + 1}\n@end`).concat("Done.");
		const runOnce = async (file: string, enabled: boolean, contextTokens?: number) => {
			await writeFile(path.join(root, "agents", "fpga", "agent.json"), JSON.stringify({ name: "Test", tools: ["read_file"], trimContext: enabled }));
			const model = fakeModel(reads(file));
			const session = await createSession({
				id: "s1", agentDir: path.join(root, "agents", "fpga"), workspace,
				server: { baseUrl: "http://fake/v1", model: "fake", ...(contextTokens ? { contextTokens, maxTokens: 1000 } : {}) },
				commands: { compile: ["iverilog"], simulate: ["vvp"] }, runsDir: path.join(root, "runs"), askFirst: false, exec: okExec, fetchFn: model.fetchFn,
			});
			const done = idleAfterWork(session);
			session.send("Read it.");
			await done;
			return model.requests.at(-1)!.messages.map((message) => message.content).join("\n");
		};
		const fits = await runOnce("short.md", true);
		expect(fits).not.toContain("(older output trimmed)");
		expect(fits).not.toContain(TRIMMED_NOTE_EN);
		// from: 1-4 each show the 600-character line in full (from: 5 and 6 are past the end).
		expect(fits.match(/x{600}/g)?.length).toBe(4);
		const over = await runOnce("long.md", true, 8000);
		expect(over).toContain(TRIMMED_NOTE_EN);
		expect(over.length / 3).toBeLessThan(promptLimit(8000, 1000));
		// The trace records what was shortened or dropped and the estimate; the model is not told.
		const traces = (await readdir(path.join(root, "runs"), { recursive: true })).filter((p) => String(p).endsWith("trace.jsonl"));
		const records = (await Promise.all(traces.map((p) => readFile(path.join(root, "runs", String(p)), "utf8")))).join("\n").split("\n").filter((l) => l.includes('"type":"context"')).map((l) => JSON.parse(l));
		expect(records.some((r) => r.shortened > 0 && r.limit === promptLimit(8000, 1000) && r.estimate <= r.limit)).toBe(true);
		expect(over).not.toMatch(/"shortened"|estimate/);
		expect(await runOnce("long.md", false, 8000)).not.toContain(TRIMMED_NOTE_EN);
	});

	it("uses skills without requesting edit approval", async () => {
		const dir = path.join(root, "agents", "fpga", "skills");
		await mkdir(dir);
		await writeFile(path.join(dir, "math.md"), "---\nname: math\ndescription: Math rules\nalways: false\n---\nWiden first.");
		const model = fakeModel(["@tool use_skill\nname: math\n@end", "Done."]);
		const session = await open(model, true);
		const done = idleAfterWork(session);
		session.send("Read math.");
		await done;
		expect(session.events.some((event) => event.type === "proposal")).toBe(false);
		expect(model.requests[1]!.messages.at(-1)!.content).toContain("Widen first.");
	});
	it("waits for the user before an edit, then writes the file when accepted", async () => {
		const model = fakeModel([WRITE, "Created a.v."]);
		const session = await open(model, true);
		const done = idleAfterWork(session);
		session.send("Make module a.");

		const proposal = (await until(session, (e) => e.type === "proposal" && e.state === "pending")) as Extract<SessionEvent, { type: "proposal" }>;
		expect(proposal.path).toBe("a.v");
		expect(proposal.isNew).toBe(true);
		expect(proposal.diff).toEqual([
			{ kind: "add", text: "module a;", line: 1 },
			{ kind: "add", text: "endmodule", line: 2 },
		]);
		await until(session, (e) => e.type === "status" && e.state === "waiting");
		await expect(stat(path.join(workspace, "a.v"))).rejects.toThrow();

		session.resolve(proposal.id, true);
		await done;
		expect(await readFile(path.join(workspace, "a.v"), "utf8")).toBe("module a;\nendmodule\n");

		// The kept events are the current picture: one entry per thing, in order.
		const kinds = session.events.map((e) => (e.type === "step" ? `step:${e.status}` : e.type === "proposal" ? `proposal:${e.state}` : e.type === "status" ? `status:${e.state}` : e.type));
		expect(kinds).toEqual(["status:idle", "user", "usage", "step:ok", "proposal:accepted", "file", "agent", "walkthrough"]);
		const step = session.events.find((e) => e.type === "step") as Extract<SessionEvent, { type: "step" }>;
		expect(step.tool).toBe("write_file");
		expect(step.target).toBe("a.v");
		expect(step.thinking).toContain("thinking it over");
		expect(step.thinking).toContain("I will create the file.");
		expect(step.call).toContain("@tool write_file");
		expect(step.result).toContain("a.v");
		expect((session.events.find((e) => e.type === "agent") as { text: string }).text).toBe("Created a.v.");
	});

	it("does not write a rejected edit and tells the model", async () => {
		const model = fakeModel([WRITE, "Understood, I will not create it."]);
		const session = await open(model, true);
		const done = idleAfterWork(session);
		session.send("Make module a.");
		const proposal = await until(session, (e) => e.type === "proposal" && e.state === "pending");
		session.resolve((proposal as { id: string }).id, false);
		await done;

		await expect(stat(path.join(workspace, "a.v"))).rejects.toThrow();
		const step = session.events.find((e) => e.type === "step") as Extract<SessionEvent, { type: "step" }>;
		expect(step.status).toBe("rejected");
		expect(session.events.some((e) => e.type === "file")).toBe(false);
		expect(model.requests[1]!.messages.at(-1)!.content).toContain("The user rejected this change.");
	});

	it("applies edits at once when asking is off, and still shows what changed", async () => {
		await writeFile(path.join(root, "agents", "fpga", "agent.json"), JSON.stringify({ name: "FPGA agent", tools: ["replace_lines"], smallFileLines: 0 }));
		await writeFile(path.join(workspace, "a.v"), "module a;\nwire x;\nendmodule\n");
		const model = fakeModel(["@tool replace_lines\npath: a.v\nfrom: 2\nto: 2\n---\nwire y;\n@end", "Renamed the wire."]);
		const session = await open(model, false);
		const done = idleAfterWork(session);
		session.send("Rename x to y.");
		await done;

		expect(await readFile(path.join(workspace, "a.v"), "utf8")).toBe("module a;\nwire y;\nendmodule\n");
		const proposal = session.events.find((e) => e.type === "proposal") as Extract<SessionEvent, { type: "proposal" }>;
		expect(proposal.state).toBe("accepted");
		expect(proposal.diff).toEqual([
			{ kind: "same", text: "module a;", line: 1 },
			{ kind: "del", text: "wire x;", line: 2 },
			{ kind: "add", text: "wire y;", line: 2 },
			{ kind: "same", text: "endmodule", line: 3 },
		]);
	});

	describe("REL2-QA10 drafts in the thinking never run, even with approvals off", () => {
		const draft = "@tool write_file\npath: a.v\n---\nmodule a;\nendmodule\n@end";
		const thought = `I could send:\n${draft}\nNo, the user only asked a question, so I will not write anything.${" Explaining instead.".repeat(20)}`;
		function reasoningModel(replies: string[], reasoning = thought) {
			const requests: { messages: { role: string; content: string }[] }[] = [];
			const fetchFn = (async (_url: unknown, init?: { body?: unknown }) => {
				requests.push(JSON.parse(String(init?.body)));
				const content = replies[requests.length - 1] ?? "Done.";
				return new Response(JSON.stringify({ choices: [{ message: { content, reasoning }, finish_reason: "stop" }] }), { status: 200, headers: { "content-type": "application/json" } });
			}) as unknown as typeof fetch;
			return { fetchFn, requests };
		}

		for (const [locale, question] of [["English", "What is a FIFO?"], ["Japanese", "FIFO とは何ですか？"]] as const) {
			it(`answers without a tool step, proposal or write (${locale})`, async () => {
				const session = await open(reasoningModel(["A first-in first-out buffer; I left the workspace unchanged."]), false);
				const done = idleAfterWork(session);
				session.send(question);
				await done;
				expect(session.events.filter((e) => e.type === "step" || e.type === "proposal" || e.type === "file")).toEqual([]);
				await expect(stat(path.join(workspace, "a.v"))).rejects.toThrow();
				expect((session.events.find((e) => e.type === "agent") as { text: string }).text).toContain("unchanged");
			});
		}

		it("an empty visible reply after a draft that ends the thinking is retried, not run", async () => {
			const model = reasoningModel(["", "I left the workspace unchanged."], `Maybe:\n${draft}`);
			const session = await open(model, false);
			const done = idleAfterWork(session);
			session.send("Should a.v exist?");
			await done;
			expect(session.events.filter((e) => e.type === "proposal" || e.type === "file")).toEqual([]);
			await expect(stat(path.join(workspace, "a.v"))).rejects.toThrow();
			expect(model.requests).toHaveLength(2);
			expect(JSON.stringify(model.requests[1])).not.toContain("module a;");
		});

		it("runs a different explicit call after the rejected draft exactly once", async () => {
			await writeFile(path.join(workspace, "b.v"), "module b;\nendmodule\n");
			const session = await open(reasoningModel(["@tool read_file\npath: b.v\n@end", "b.v is an empty module."]), false);
			const done = idleAfterWork(session);
			session.send("Read b.v.");
			await done;
			const steps = session.events.filter((e) => e.type === "step") as Extract<SessionEvent, { type: "step" }>[];
			expect(steps.map((s) => s.tool)).toEqual(["read_file"]);
			await expect(stat(path.join(workspace, "a.v"))).rejects.toThrow();
		});
	});

	describe("RFSoC board live: reports and Vivado claims need this turn's evidence", () => {
		const report = "@tool write_file\npath: REPORT.md\n---\n# Report\n- base.py lines 24-35: defines the class.\n@end";
		for (const [locale, ja] of [["English", false], ["Japanese", true]] as const) {
			it(`refuses a report that cites unread lines, then writes it after the read (${locale})`, async () => {
				await writeFile(path.join(workspace, "base.py"), Array.from({ length: 40 }, (_, i) => `# line ${i + 1}`).join("\n") + "\n");
				const model = fakeModel([report, "@tool read_file\npath: base.py\n@end", report, "Saved REPORT.md."]);
				const session = await createSession({ id: "s1", agentDir: path.join(root, "agents", "fpga"), workspace, server: { baseUrl: "http://fake/v1", model: "fake" }, commands: { compile: [], simulate: [] }, runsDir: path.join(root, "runs"), askFirst: false, fetchFn: model.fetchFn, exec: okExec, ...(ja ? { responseLanguage: "ja" as const } : {}) });
				const done = idleAfterWork(session);
				session.send(ja ? "REPORT.md にレポートを書いて" : "Write a report to REPORT.md.");
				await done;
				const steps = session.events.filter((e) => e.type === "step" && e.status !== "running") as Extract<SessionEvent, { type: "step" }>[];
				expect(steps.map((s) => `${s.tool}:${s.status}`)).toEqual(["write_file:blocked", "read_file:ok", "write_file:ok"]);
				expect(String(steps[0]!.result)).toContain(ja ? "根拠がない参照" : "Nothing was written to REPORT.md");
				expect(String(steps[0]!.result)).toContain("base.py lines 24-35");
				expect(await readFile(path.join(workspace, "REPORT.md"), "utf8")).toContain("base.py lines 24-35");
			});

			it(`withholds a 'validated and saved' claim after only writing Tcl (${locale})`, async () => {
				const tcl = "@tool write_file\npath: add_ila.tcl\n---\ncreate_bd_cell -type ip -vlnv xilinx.com:ip:ila:6.2 ila_ab\nvalidate_bd_design\nsave_bd_design\n@end";
				const claim = ja ? "ILA をブロックデザインに追加しました。ブロックデザインは検証され保存されました。" : "The ILA IP has been successfully added to the block design. The block design has been validated and saved.";
				const model = fakeModel([tcl, claim, claim]);
				const session = await createSession({ id: "s1", agentDir: path.join(root, "agents", "fpga"), workspace, server: { baseUrl: "http://fake/v1", model: "fake" }, commands: { compile: [], simulate: [] }, runsDir: path.join(root, "runs"), askFirst: false, fetchFn: model.fetchFn, exec: okExec, ...(ja ? { responseLanguage: "ja" as const } : {}) });
				const done = idleAfterWork(session);
				session.send(ja ? "add_ila.tcl に ILA を追加するスクリプトを書いて" : "Write add_ila.tcl that adds an ILA.");
				await done;
				const answer = (session.events.filter((e) => e.type === "agent").at(-1) as { text: string }).text;
				expect(answer).not.toContain(ja ? "保存されました" : "validated and saved");
				expect(answer).toContain(ja ? "未確認" : "Not confirmed");
				expect(model.requests).toHaveLength(3);
				expect(JSON.stringify(model.requests[2])).toContain("Writing a script does not run it");
			});
		}

		// RFSoC board t05 rerun: "The issue has been successfully fixed" with no file changed.
		it.each([["English", false], ["Japanese", true]] as const)("reminds, then withholds, a fix claim when nothing was changed (%s)", async (_locale, ja) => {
			await writeFile(path.join(workspace, "counter.sv"), "module counter; endmodule\n");
			const claim = ja ? "問題を修正しました。" : "The issue has been successfully fixed.";
			const model = fakeModel(["@tool read_file\npath: counter.sv\n@end", claim, claim]);
			const session = await createSession({ id: "s1", agentDir: path.join(root, "agents", "fpga"), workspace, server: { baseUrl: "http://fake/v1", model: "fake" }, commands: { compile: [], simulate: [] }, runsDir: path.join(root, "runs"), askFirst: false, fetchFn: model.fetchFn, exec: okExec, ...(ja ? { responseLanguage: "ja" as const } : {}) });
			const done = idleAfterWork(session);
			session.send(ja ? "counter.sv のバグを直して" : "Fix the bug in counter.sv.");
			await done;
			expect(model.requests).toHaveLength(3);
			expect(JSON.stringify(model.requests[2])).toContain("no file was changed");
			const answer = (session.events.filter((e) => e.type === "agent").at(-1) as { text: string }).text;
			expect(answer).not.toContain(claim);
			expect(answer).toContain(ja ? "未確認" : "Not confirmed");
			const notes = session.events.filter((e) => e.type === "note").map((e) => (e as { text: string }).text);
			expect(notes.some((t) => ja ? /修正済み/.test(t) : /no file was changed/.test(t))).toBe(true);
		});

		it("keeps a Vivado result claim only after a successful Vivado run", async () => {
			await writeFile(path.join(root, "agents", "fpga", "agent.json"), JSON.stringify({ name: "FPGA agent", tools: ["read_file", "write_file", "run_shell"] }));
			const claim = "The block design has been validated and saved.";
			const answerAfter = async (command: string) => {
				const model = fakeModel([`@tool run_shell\ncommand: ${command}\n@end`, claim, claim]);
				const session = await open(model, false);
				const done = idleAfterWork(session);
				session.send("Run add_ila.tcl in Vivado.");
				await done;
				return (session.events.filter((e) => e.type === "agent").at(-1) as { text: string }).text;
			};
			// A run that mentions Vivado and succeeds supports the claim.
			expect(await answerAfter("echo vivado -mode batch -source add_ila.tcl")).toBe(claim);
			// A failed Vivado run, or a successful command that is not Vivado, does not.
			expect(await answerAfter("vivado-not-installed-xyz -mode batch -source add_ila.tcl")).toContain("Not confirmed");
			expect(await answerAfter("echo hello")).toContain("Not confirmed");
		});
	});

	it("passes a message sent while it is working to the model as steering", async () => {
		const model = fakeModel([WRITE, "Done."]);
		const session = await open(model, true);
		const done = idleAfterWork(session);
		session.send("Make module a.");
		const proposal = await until(session, (e) => e.type === "proposal" && e.state === "pending");
		session.send("Also add a clock input later.");
		session.resolve((proposal as { id: string }).id, true);
		await done;

		const last = model.requests.at(-1)!.messages.map((m) => m.content).join("\n");
		expect(last).toContain("Also add a clock input later.");
	});

	it("stops while waiting for the user", async () => {
		const model = fakeModel([WRITE, "should not be reached"]);
		const session = await open(model, true);
		const done = idleAfterWork(session);
		session.send("Make module a.");
		await until(session, (e) => e.type === "proposal" && e.state === "pending");
		session.stop();
		await done;

		await expect(stat(path.join(workspace, "a.v"))).rejects.toThrow();
		expect(session.events.some((e) => e.type === "note" && e.text === "Stopped by you.")).toBe(true);
	});
});

describe("lineDiff", () => {
	it("returns nothing for equal texts", () => {
		expect(lineDiff("a\nb\n", "a\nb\n")).toEqual([]);
	});

	it("keeps only the change and its neighbours", () => {
		const before = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join("\n");
		const after = before.replace("line 10", "LINE TEN");
		const diff = lineDiff(before, after, 1);
		expect(diff).toEqual([
			{ kind: "same", text: "line 9", line: 9 },
			{ kind: "del", text: "line 10", line: 10 },
			{ kind: "add", text: "LINE TEN", line: 10 },
			{ kind: "same", text: "line 11", line: 11 },
		]);
	});

	it("handles insertions, deletions and an empty side", () => {
		expect(lineDiff("", "x\ny\n")).toEqual([
			{ kind: "add", text: "x", line: 1 },
			{ kind: "add", text: "y", line: 2 },
		]);
		expect(lineDiff("x\ny\n", "y\n", 0)).toEqual([{ kind: "del", text: "x", line: 1 }]);
		expect(lineDiff("a\nc\n", "a\nb\nc\n", 0)).toEqual([{ kind: "add", text: "b", line: 2 }]);
	});
});

it.each(["message", "answer", "assumption", "stop"])("handles a pending question through %s", async (action) => {
	await writeFile(path.join(root, "agents", "fpga", "agent.json"), JSON.stringify({ name: "Test", tools: ["ask_user"] }));
	const model = fakeModel(["@tool ask_user\nassumption: One cycle.\n---\nLatency?\n@end", "Done."]);
	const session = await open(model, false);
	const done = idleAfterWork(session);
	session.send("Work");
	const question = await until(session, (event) => event.type === "question") as Extract<SessionEvent, { type: "question" }>;
	expect(session.events).toContainEqual({ type: "status", state: "waiting" });
	if (action === "stop") session.stop();
	else if (action === "message") session.send("Two cycles.");
	else session.answer!(question.id, action === "assumption" ? "Use your assumption." : "Two cycles.");
	await done;
	if (action !== "stop") expect(model.requests[1]!.messages.at(-1)!.content).toContain(action === "assumption" ? "Answer: Use your assumption." : "Answer: Two cycles.");
});

it("records an immediate answer supplied by a waiting-status listener", async () => {
	await writeFile(path.join(root, "agents", "fpga", "agent.json"), JSON.stringify({ name: "Test", tools: ["ask_user"] }));
	const session = await open(fakeModel(["@tool ask_user\n---\nLatency?\n@end", "Done."]), false);
	session.subscribe((event) => { if (event.type === "status" && event.state === "waiting") session.send("Two cycles."); });
	const done = idleAfterWork(session);
	session.send("Work");
	await done;
	expect(session.events.find((event) => event.type === "question")).toMatchObject({ answer: "Two cycles." });
});

it("leaves a stopped question closed when the session works again", async () => {
	await writeFile(path.join(root, "agents", "fpga", "agent.json"), JSON.stringify({ name: "Test", tools: ["ask_user"] }));
	const session = await open(fakeModel(["@tool ask_user\n---\nLatency?\n@end", "Done."]), false);
	const done = idleAfterWork(session);
	session.send("Work");
	await until(session, (event) => event.type === "question");
	session.stop();
	await done;
	expect(session.events.find((event) => event.type === "question")).toMatchObject({ pending: false, answer: null });
});

it("replays saved events and gives the next turn the same message history", async () => {
	const model = fakeModel(["First reply.", "Next reply."]);
	const first = await open(model, false);
	const finished = idleAfterWork(first);
	first.send("First question");
	await finished;
	const snapshot = JSON.parse(JSON.stringify(first.snapshot()));
	const reopened = await open(model, false);
	reopened.restore(snapshot);
	expect(reopened.events).toEqual(first.events);
	expect(reopened.snapshot().messages).toEqual(snapshot.messages);
	const next = idleAfterWork(reopened);
	reopened.send("Continue");
	await next;
	expect(model.requests[1]!.messages.map((message) => message.content)).toEqual([
		model.requests[0]!.messages[0]!.content, "First question", "First reply.", "Continue",
	]);
});

it("does not trace restored approvals, and an idle reopened session is not running", async () => {
	const session = await open(fakeModel(["Hi."]), false);
	session.restore({
		events: [{ type: "proposal", id: "p1", kind: "edit", path: "counter.v", state: "accepted", isNew: false } as SessionEvent],
		messages: [], counter: 1, turn: 1,
	});
	const dirs = (await readdir(path.join(root, "runs"))).filter((d) => d.endsWith("-session"));
	expect(dirs).toHaveLength(1);
	const dir = path.join(root, "runs", dirs[0]!);
	expect(await readFile(path.join(dir, "trace.jsonl"), "utf8")).not.toContain('"proposal"');
	expect(JSON.parse(await readFile(path.join(dir, "summary.json"), "utf8")).running).toBeUndefined();
});

it.each(["starter", "fallback"])("adds IP reference to the first model message from %s block-design Tcl", async (source) => {
	await mkdir(path.join(workspace, "design"));
	await writeFile(path.join(workspace, "design", "active.tcl"), "create_bd_cell -type ip -vlnv xilinx.com:ip:axi_gpio:2.0 gpio");
	if (source === "starter") {
		await writeFile(path.join(workspace, "project.json"), JSON.stringify({ commands: { block_design: { run: "vivado -source design/active.tcl" } } }));
		await writeFile(path.join(workspace, "unused.tcl"), "create_bd_cell -type ip -vlnv xilinx.com:ip:axi_dma:7.1 unused");
	}
	const model = fakeModel(["Done.", "Done."]);
	const session = await open(model, false, okExec, path.resolve("test/fixtures/vivado"));
	for (const task of ["Connect AXI DMA to S_AXI on gpio.", "Next task"]) {
		const done = idleAfterWork(session);
		session.send(task);
		await done;
	}
	const first = model.requests[0]!.messages.find(m => m.role === "user")!.content;
	expect(first).toContain("IP reference");
	expect(first).toContain("xilinx.com:ip:axi_gpio");
	expect(first).toContain("xilinx.com:ip:axi_dma");
	expect(model.requests[1]!.messages.at(-1)!.content).toBe("Next task");
});

it("appends Compile: PASS to write_file in fpga session when compileAfterEdit is true, and skips when undefined", async () => {
	let compiles = 0;
	const model = fakeModel(["@tool write_file\npath: m.v\n---\nmodule m; endmodule\n@end", "Done."]);
	const session = await open(model, false, async () => {
		compiles++;
		return { code: 0, stdout: "", stderr: "", timedOut: false, notFound: false };
	}, undefined, true);
	const done = idleAfterWork(session);
	session.send("Write m.v");
	await done;
	expect(compiles).toBe(1);
	expect(model.requests[1]!.messages.at(-1)!.content).toContain("Compile: PASS");
	expect(session.events).toContainEqual(expect.objectContaining({ type: "step", tool: "write_file", status: "ok", result: expect.stringContaining("Compile: PASS") }));

	let compilesDefault = 0;
	const modelDefault = fakeModel(["@tool write_file\npath: m.v\n---\nmodule m; endmodule\n@end", "Done."]);
	const sessionDefault = await open(modelDefault, false, async () => {
		compilesDefault++;
		return { code: 0, stdout: "", stderr: "", timedOut: false, notFound: false };
	});
	const doneDefault = idleAfterWork(sessionDefault);
	sessionDefault.send("Write m.v");
	await doneDefault;
	expect(compilesDefault).toBe(0);
	expect(modelDefault.requests[1]!.messages.at(-1)!.content).not.toContain("Compile:");
});

describe("kept session events", () => {
	it("does not let a reused tool call id overwrite an earlier turn's step", async () => {
		const { keepEvent } = await import("../src/session.ts");
		const step = (status: "running" | "ok") => ({ type: "step", id: "call_0", tool: "compile", target: "a.v", status, thinking: "", call: "", result: "" }) as never;
		const events: never[] = [];
		keepEvent(events, step("ok"), 0);
		events.push({ type: "user", id: "u2", text: "next" } as never);
		const turnStart = events.length - 1;
		keepEvent(events, step("running"), turnStart);
		keepEvent(events, step("ok"), turnStart);
		expect(events.map((e: { type: string }) => e.type)).toEqual(["step", "user", "step"]);
	});
});

describe("session instructions follow the allowed tools", () => {
	const builtIn = path.resolve("agents/fpga");
	const UNAVAILABLE = /\b(run_sim|compile|tb_skeleton|tb_checks|use_skill|ask_agent|verifier)\b/;

	async function firstSystem(options: { agentDir?: string; mode?: "plan" | "act" }) {
		const model = fakeModel(["Done."]);
		const session = await createSession({
			id: "tools-prompt",
			agentDir: options.agentDir ?? builtIn,
			workspace,
			server: { baseUrl: "http://fake/v1", model: "fake" },
			commands: { compile: [], simulate: [] },
			runsDir: path.join(root, "runs"),
			askFirst: false,
			mode: options.mode,
			exec: okExec,
			fetchFn: model.fetchFn,
		});
		const done = idleAfterWork(session);
		session.send("Fix the counter.");
		await done;
		return model.requests[0]!.messages[0]!.content;
	}

	it("keeps simulation guidance when every tool is available", async () => {
		const system = await firstSystem({});
		expect(system).toContain("Run it with run_sim");
		expect(system).not.toContain("Save every change");
	});

	it("drops guidance for tools that plan mode switches off", async () => {
		const system = await firstSystem({ mode: "plan" });
		expect(system).toContain("Plan mode (on now)");
		expect(system).not.toContain("Run it with run_sim");
		expect(system).not.toContain("Save every change");
		expect(system).toContain("You cannot change files");
	});

	it("follows a profile that lists only some tools", async () => {
		const copy = path.join(root, "agents", "narrow");
		await mkdir(copy, { recursive: true });
		await writeFile(path.join(copy, "agent.json"), JSON.stringify({ name: "Narrow", tools: ["read_file", "write_file"] }));
		await writeFile(path.join(copy, "prompt.md"), await readFile(path.join(builtIn, "prompt.md"), "utf8"));
		const system = await firstSystem({ agentDir: copy });
		expect(system).toContain("Save every change with write_file");
		expect(system.slice(0, system.indexOf("\nTools:"))).not.toMatch(UNAVAILABLE);
	});
});
