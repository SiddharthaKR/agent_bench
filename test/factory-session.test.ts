// REL3-F: an FPGA Factory session in Work. The user's own words reach automatic factory preparation once,
// through the existing approval gate, and the session cannot fall back to direct file editing.
import { cp, mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createEngine } from "../src/engine.ts";
import type { SessionEvent } from "../src/shared/api.ts";

const fifoFixture = path.resolve(import.meta.dirname, "fixtures", "projects", "fifo-nested");
let root: string;
let folder: string;

beforeEach(async () => {
	root = await mkdtemp(path.join(tmpdir(), "factory-session-"));
	folder = path.join(root, "project");
	await cp(fifoFixture, folder, { recursive: true });
	await cp(path.resolve("agents"), path.join(root, "agents"), { recursive: true });
	await mkdir(path.join(root, "agents", "plain"), { recursive: true });
	await writeFile(path.join(root, "agents", "plain", "agent.json"), JSON.stringify({ name: "Plain", tools: ["read_file", "write_file"] }));
	await writeFile(path.join(root, "agents", "plain", "prompt.md"), "You are plain.");
	await writeFile(path.join(root, "config.json"), JSON.stringify({ servers: { local: { model: "test-model", baseUrl: "http://fake" } } }));
});
afterEach(async () => { await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });

const english = "Change the FIFO depth to 32, preserve latency and verify.";
const japanese = "FIFO の深さを 32 に変更し、レイテンシを保って検証してください。";

/** The chat model replies in order; workers (their prompts name the factory steps) answer "Done." unless `worker` scripts them. */
function chatModel(replies: string[], worker?: (messages: Array<{ role: string; content: string }>) => string | undefined | Promise<string | undefined>) {
	const chat: string[] = [];
	let workers = 0;
	const fetchFn = async (_url: unknown, init?: RequestInit) => {
		const body = JSON.parse(String(init?.body)) as { messages: Array<{ role: string; content: string }> };
		const system = body.messages[0]?.content ?? "";
		if (!system.includes("## FPGA Factory") && !system.includes("You are plain.")) { workers++; return Response.json({ choices: [{ message: { content: (await worker?.(body.messages)) ?? "Done." }, finish_reason: "stop" }] }); }
		chat.push(system);
		const content = replies.shift() ?? "Done.";
		return Response.json({ choices: [{ message: { content }, finish_reason: "stop" }] });
	};
	return { fetchFn, chat, workers: () => workers };
}

async function factoryTurn(replies: string[], text: string, options: { mode?: "plan"; language?: "ja"; askFirst?: boolean; decide?: boolean } = {}) {
	const model = chatModel(replies);
	const engine = createEngine({ root, defaultFolder: folder, fetchFn: model.fetchFn });
	const session = await engine.createSession({ agent: "fpga", factory: true, server: "local", folder, askFirst: options.askFirst ?? true, ...(options.language ? { responseLanguage: options.language } : {}), ...(options.mode ? { mode: options.mode } : {}) } as Parameters<typeof engine.createSession>[0]);
	const cards: Extract<SessionEvent, { type: "proposal" }>[] = [];
	const idle = new Promise<void>((resolve) => {
		const off = session.subscribe((event) => {
			if (event.type === "proposal" && event.state === "pending") {
				cards.push(event);
				session.resolve(event.id, event.label === "Apply verified changes" ? false : options.decide ?? true);
			}
			if (event.type === "status" && event.state === "idle") { off(); resolve(); }
		});
	});
	session.send(text);
	await idle;
	const steps = session.events.filter((e): e is Extract<SessionEvent, { type: "step" }> => e.type === "step");
	const runs = await readdir(path.join(root, "runs", "workflow-runs")).catch(() => []);
	return { session, model, cards, steps, runs };
}

it.each([
	["English", english, undefined],
	["Japanese", japanese, "ja" as const],
])("sends the user's own task to one prepared factory run without the word factory or a workflow id (%s)", async (_locale, request, language) => {
	const top = await readFile(path.join(folder, "hw", "rtl", "stream_top.sv"), "utf8");
	// The harness routes an explicit request; the model only reports.
	const { session, model, cards, steps, runs } = await factoryTurn(["The factory task started."], request, { language });
	expect(cards[0]).toMatchObject({ label: "Run factory task" });
	expect(steps.filter((s) => s.tool === "run_workflow")).toHaveLength(1);
	expect(runs).toHaveLength(1);
	const saved = JSON.parse(await readFile(path.join(root, "runs", "workflow-runs", runs[0]!, "run.json"), "utf8")) as { workflow: { id: string }; task: string };
	expect(saved).toMatchObject({ workflow: { id: "auto-factory" }, task: request });
	// REL3-A6: the finished run's recorded result ends the turn; the model is not asked to paraphrase it.
	expect(model.chat).toHaveLength(0);
	const followUp = new Promise<void>((resolve) => { const off = session.subscribe((e) => { if (e.type === "status" && e.state === "idle") { off(); resolve(); } }); });
	session.send(language ? "FIFO の深さはいくつですか？" : "How deep is the FIFO now?");
	await followUp;
	// Act mode offers reading tools and run_workflow only: no direct editing.
	expect(model.chat[0]).toContain("## FPGA Factory");
	expect(model.chat[0]).toContain("\n- run_workflow:");
	expect(model.chat[0]).not.toContain("\n- write_file:");
	expect(await readFile(path.join(folder, "hw", "rtl", "stream_top.sv"), "utf8")).toBe(top);
	// Traces name the session FPGA Factory.
	const traces = (await readdir(path.join(root, "runs"), { recursive: true })).filter((name) => name.endsWith("trace.jsonl") && name.includes("fpga-session"));
	const texts = await Promise.all(traces.map((name) => readFile(path.join(root, "runs", name), "utf8")));
	expect(texts.some((text) => text.includes('"agent":"FPGA Factory"'))).toBe(true);
}, 120000);

it("never edits project files directly, even when the model tries", async () => {
	const top = await readFile(path.join(folder, "hw", "rtl", "stream_top.sv"), "utf8");
	const { steps, runs } = await factoryTurn(["@tool write_file\npath: hw/rtl/stream_top.sv\n---\nmodule stream_top; endmodule\n@end"], english);
	expect(steps.some((s) => s.tool === "write_file" && s.status === "ok")).toBe(false);
	expect(await readFile(path.join(folder, "hw", "rtl", "stream_top.sv"), "utf8")).toBe(top);
	// The only work is the routed factory run with the user's words, on an isolated copy.
	expect(runs).toHaveLength(1);
});

it.each([
	["a paraphrased task", "@tool run_workflow\ntask: Make the FIFO bigger.\n@end", /verbatim/],
	["a saved workflow id", "@tool run_workflow\nworkflow: fpga-factory\ntask: " + english + "\n@end", /prepared from the open project/],
])("refuses the model's own call with %s", async (_name, reply, reason) => {
	// The routed plan is declined, so the model keeps the turn; its own bad call after it is still refused.
	// (A finished run ends the turn with its recorded result, so no model call follows it.)
	const { steps, runs } = await factoryTurn([reply], english, { decide: false });
	const calls = steps.filter((s) => s.tool === "run_workflow");
	expect(calls).toHaveLength(2);
	expect(calls[1]?.status).toBe("blocked");
	expect(calls[1]?.result).toMatch(reason);
	expect(runs).toHaveLength(0);
});

it("starts one run per message even if the model repeats the call", async () => {
	const call = `@tool run_workflow\ntask: ${english}\n@end`;
	// REL3-A6: the finished run's recorded result ends the turn, so the model never gets the chance to repeat the call.
	const { steps, runs, model } = await factoryTurn([call, call], english);
	expect(steps.filter((s) => s.tool === "run_workflow")).toHaveLength(1);
	expect(model.chat).toHaveLength(0);
	expect(runs).toHaveLength(1);
}, 120000);

it.each([
	["a declined plan", { decide: false }],
	["plan mode", { mode: "plan" as const }],
])("starts no worker with %s", async (_name, options) => {
	const { runs, model } = await factoryTurn([`@tool run_workflow\ntask: ${english}\n@end`], english, options);
	expect(runs).toHaveLength(0);
	expect(model.workers()).toBe(0);
});

it.each([
	["English, approval on", "How deep is this FIFO?", true],
	["English, approval off", "Would adding a counter change latency?", false],
	["Japanese, approval off", "カウンタを追加するとレイテンシは変わりますか？", false],
])("starts nothing when the model wrongly dispatches a question verbatim (%s)", async (_name, question, askFirst) => {
	const before = await readFile(path.join(folder, "hw", "rtl", "sync_fifo.sv"), "utf8");
	const { runs, model, steps, cards } = await factoryTurn([`@tool run_workflow\ntask: ${question}\n@end`], question, { askFirst });
	expect(steps.find((s) => s.tool === "run_workflow")?.result).toMatch(/question|status/);
	expect(cards.filter((c) => c.label === "Run factory task")).toHaveLength(0);
	expect(runs).toHaveLength(0);
	expect(model.workers()).toBe(0);
	expect(await readFile(path.join(folder, "hw", "rtl", "sync_fifo.sv"), "utf8")).toBe(before);
});

// Measured with local qwen3:8b (A/B arm A): the model copied the request but dropped its final period, the guard refused
// it as "an earlier request", and the model looped. Trailing punctuation is not a different request; wording still is.
it.each([
	["English, final period dropped", english, english.replace(/\.$/, ""), undefined],
	["English, trailing space", english, english + "  ", undefined],
	["Japanese, final 。 dropped", japanese, japanese.replace(/。$/, ""), "ja" as const],
])("starts the user's exact request when the model's copy differs only at the end (%s)", async (_name, request, copied, language) => {
	const { cards, runs } = await factoryTurn([`@tool run_workflow\ntask: ${copied}\n@end`], request, { language });
	expect(cards[0]).toMatchObject({ label: "Run factory task" });
	expect(runs).toHaveLength(1);
	const saved = JSON.parse(await readFile(path.join(root, "runs", "workflow-runs", runs[0]!, "run.json"), "utf8")) as { task: string };
	expect(saved.task).toBe(request);
}, 120000);

it.each([
	["a changed word", english.replace("32", "64")],
	["a dropped clause", "Change the FIFO depth to 32."],
	["an added ending", english + " Also add a counter."],
])("still refuses a copy with %s", async (_name, copied) => {
	const { steps, runs } = await factoryTurn([`@tool run_workflow\ntask: ${copied}\n@end`], english, { decide: false });
	// Only the routed call carries the user's exact words; the model's altered copy is refused.
	expect(steps.filter((s) => s.tool === "run_workflow")[1]?.result).toMatch(/verbatim/);
	expect(runs).toHaveLength(0);
});

// Seen with local qwen3:8b: code in a Factory reply drew the save reminder, which names write_file, a tool this session does not have.
it.each([
	["English", undefined],
	["Japanese", "ja" as const],
])("never tells the model to save code with write_file (%s)", async (_name, language) => {
	const code = "```systemverilog\nmodule stream_top;\n\tsync_fifo #(.DEPTH(32)) u_fifo ();\nendmodule\n```";
	const { steps, runs, model } = await factoryTurn([code, "Done."], language ? japanese : english, { language, decide: false });
	expect(model.chat).toHaveLength(1);
	expect(steps.map((s) => s.tool)).toEqual(["run_workflow"]);
	expect(runs).toHaveLength(0);
});

it("answers a question without starting anything", async () => {
	const { runs, model, steps } = await factoryTurn(["The FIFO is 16 words deep."], "How deep is the FIFO?");
	expect(steps.some((s) => s.tool === "run_workflow")).toBe(false);
	expect(runs).toHaveLength(0);
	expect(model.workers()).toBe(0);
});

// REL3-G1: a dispatch belongs to the request being executed, never to an earlier or partial one.
type FactorySession = Awaited<ReturnType<ReturnType<typeof createEngine>["createSession"]>> & {
	send(text: string, request?: string): void;
	snapshot(): unknown; restore(snapshot: unknown): void;
};
/** A Factory session whose chat model replies from a queue; workers answer "Done.". */
async function openFactory(replies: string[], options: { askFirst?: boolean; decide?: (label: string) => boolean | Promise<boolean>; worker?: Parameters<typeof chatModel>[1]; id?: string } = {}) {
	const model = chatModel(replies, options.worker);
	const engine = createEngine({ root, defaultFolder: folder, fetchFn: model.fetchFn });
	const create = async () => await engine.createSession({ agent: "fpga", factory: true, server: "local", folder, askFirst: options.askFirst ?? false, ...(options.id ? { id: options.id } : {}) } as Parameters<typeof engine.createSession>[0]) as FactorySession;
	const session = await create();
	const cards: Extract<SessionEvent, { type: "proposal" }>[] = [];
	const watch = (target: FactorySession) => target.subscribe((event) => {
		if (event.type === "proposal" && event.state === "pending") {
			cards.push(event);
			void Promise.resolve(options.decide?.(event.label ?? "") ?? true).then((ok) => target.resolve(event.id, event.label === "Apply verified changes" ? false : ok));
		}
	});
	watch(session);
	const turn = async (target: FactorySession, text: string, request?: string) => {
		const idle = new Promise<void>((resolve) => { const off = target.subscribe((e) => { if (e.type === "status" && e.state === "idle") { off(); resolve(); } }); });
		target.send(text, request);
		await idle;
	};
	const runs = async () => (await readdir(path.join(root, "runs", "workflow-runs")).catch(() => [])).length;
	const calls = (target: FactorySession) => target.events.filter((e): e is Extract<SessionEvent, { type: "step" }> => e.type === "step" && e.tool === "run_workflow");
	return { session, model, cards, turn, runs, calls, create, watch };
}
const callWith = (task: string, project?: string) => `@tool run_workflow\ntask: ${task}\n${project ? `project: ${project}\n` : ""}@end`;

it("accepts the typed request Work sends alongside its context", async () => {
	const f = await openFactory([callWith(english)]);
	await f.turn(f.session, `Current file: hw/rtl/sync_fifo.sv\n\n${english}`, english);
	expect(await f.runs()).toBe(1);
}, 120000);

it("does not run an earlier task again when the model repeats it during a later question", async () => {
	const f = await openFactory([callWith(english), "Done.", callWith(english)]);
	await f.turn(f.session, english);
	expect(await f.runs()).toBe(1);
	await f.turn(f.session, "What is the status?");
	expect(await f.runs()).toBe(1);
	expect(f.calls(f.session).at(-1)?.status).toBe("blocked");
}, 120000);

it("does not run an earlier task after a restore either", async () => {
	const f = await openFactory([callWith(english), "Done.", callWith(english)]);
	await f.turn(f.session, english);
	const restored = await f.create();
	restored.restore(f.session.snapshot());
	await f.turn(restored, "What is the status?");
	expect(await f.runs()).toBe(1);
}, 120000);

it("refuses the last paragraph of a request as if it were the whole request", async () => {
	const request = `For example, someone once asked:\n\n${english}`;
	// Approval is off, but a run the harness routed still waits for the user; declining starts nothing.
	const f = await openFactory([callWith(english)], { decide: () => false });
	await f.turn(f.session, request);
	expect(f.cards.filter((c) => c.label === "Run factory task")).toHaveLength(1);
	expect(await f.runs()).toBe(0);
	expect(f.model.workers()).toBe(0);
});

it("runs an intentional repeat of the same words as a new request", async () => {
	const f = await openFactory([callWith(english), "Done.", callWith(english)]);
	await f.turn(f.session, english);
	await f.turn(f.session, english);
	expect(await f.runs()).toBe(2);
}, 180000);

it("ties an approval to its own request while a later question waits", async () => {
	let approve!: (ok: boolean) => void;
	const gate = new Promise<boolean>((resolve) => { approve = resolve; });
	const f = await openFactory([callWith(english), "Done.", callWith(english)], { askFirst: true, decide: (label) => label === "Run factory task" && f.cards.length === 1 ? gate : true });
	const idle = new Promise<void>((resolve) => { let seen = 0; const off = f.session.subscribe((e) => { if (e.type === "status" && e.state === "idle" && ++seen === 1) { off(); resolve(); } }); });
	f.session.send(english);
	await expect.poll(() => f.cards.length).toBe(1);
	f.session.send("How deep is the FIFO?");
	approve(true);
	await idle;
	await expect.poll(() => f.session.events.filter((e) => e.type === "status" && (e as { state?: string }).state === "idle").length, { timeout: 60000 }).toBeGreaterThan(0);
	await new Promise((resolve) => setTimeout(resolve, 1000));
	expect(await f.runs()).toBe(1);
}, 180000);

describe("choosing among several Vivado projects", () => {
	const xpr = "hw/vivado/fifo_demo_prj/fifo_demo_prj.xpr";
	beforeEach(async () => {
		await mkdir(path.join(folder, "alt", "b"), { recursive: true });
		await writeFile(path.join(folder, "alt", "b", "b.xpr"), "<Project/>");
	});
	it("continues the pending task once with an offered project", async () => {
		const f = await openFactory([callWith(english), "Which project?", callWith(english, xpr), "Done.", callWith(english, xpr)]);
		await f.turn(f.session, english);
		expect(await f.runs()).toBe(0);
		await f.turn(f.session, "The first one.");
		expect(await f.runs()).toBe(1);
		await f.turn(f.session, "Thanks, and the status?");
		expect(await f.runs()).toBe(1);
	}, 180000);
	it("refuses a project that was not offered", async () => {
		const f = await openFactory([callWith(english), "Which project?", callWith(english, "other/c.xpr")]);
		await f.turn(f.session, english);
		await f.turn(f.session, "Use other/c.xpr.");
		expect(await f.runs()).toBe(0);
		expect(f.calls(f.session).at(-1)?.result).toMatch(/not one of the Vivado projects offered/);
	});
	it("refuses a range the model adds when it continues with the chosen project", async () => {
		const ranged = `@tool run_workflow\ntask: ${english}\nproject: ${xpr}\ntoStep: review\n@end`;
		const f = await openFactory([callWith(english), "Which project?", ranged]);
		await f.turn(f.session, english);
		await f.turn(f.session, "The first one.");
		expect(await f.runs()).toBe(0);
		expect(f.calls(f.session).at(-1)?.result).toMatch(/stopping point comes from the user's own words/);
	});
	it("forgets the pending choice after Stop", async () => {
		const f = await openFactory([callWith(english), "Which project?", callWith(english, xpr)]);
		await f.turn(f.session, english);
		f.session.stop();
		await f.turn(f.session, "The first one.");
		expect(await f.runs()).toBe(0);
	});
});

it("refuses a factory session for an agent without automatic factory support", async () => {
	const engine = createEngine({ root, defaultFolder: folder, fetchFn: chatModel([]).fetchFn });
	await expect(engine.createSession({ agent: "plain", factory: true, server: "local", folder, askFirst: true } as Parameters<typeof engine.createSession>[0]))
		.rejects.toThrow(/FPGA Factory is not available/);
});

it("keeps an ordinary FPGA agent session unchanged", async () => {
	const model = chatModel([]);
	const engine = createEngine({ root, defaultFolder: folder, fetchFn: async (url, init) => {
		const body = JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> };
		model.chat.push(body.messages[0]!.content);
		return Response.json({ choices: [{ message: { content: "Done." }, finish_reason: "stop" }] });
	} });
	const session = await engine.createSession({ agent: "fpga", server: "local", folder, askFirst: true });
	const idle = new Promise<void>((resolve) => { const off = session.subscribe((e) => { if (e.type === "status" && e.state === "idle") { off(); resolve(); } }); });
	session.send("hello");
	await idle;
	expect(model.chat[0]).toContain("\n- write_file:");
	expect(model.chat[0]).toContain("\n- run_workflow:");
	expect(model.chat[0]).not.toContain("## FPGA Factory");
});

it("persists the Factory choice with the session and keeps it after a restart and reopen", async () => {
	const { createAppServer } = await import("../src/server/http.ts");
	const systems: string[] = [];
	const engine = createEngine({ root, defaultFolder: folder, fetchFn: async (_url, init) => {
		systems.push((JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> }).messages[0]!.content);
		return Response.json({ choices: [{ message: { content: "Answered." }, finish_reason: "stop" }] });
	} });
	const serve = async () => {
		const server = createAppServer(engine, { runsDirs: [path.join(root, "runs")] });
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const address = server.address() as { port: number };
		const base = `http://127.0.0.1:${address.port}/api/sessions`;
		const call = (route: string, method = "GET", body?: unknown) => fetch(base + route, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
		const close = async () => { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); };
		return { call, close };
	};
	let api = await serve();
	expect((await api.call("", "POST", { agent: "fpga", factory: "yes", server: "local", folder, askFirst: true })).status).toBe(400);
	const created = await api.call("", "POST", { agent: "fpga", factory: true, server: "local", folder, askFirst: true });
	expect(created.status).toBe(200);
	const { id } = await created.json() as { id: string };
	const ordinary = await (await api.call("", "POST", { agent: "fpga", server: "local", folder, askFirst: true })).json() as { id: string };
	const list = await (await api.call("?" + new URLSearchParams({ folder }))).json() as Array<{ id: string; agent: string; factory?: boolean }>;
	expect(list.find((s) => s.id === id)).toMatchObject({ agent: "fpga", factory: true });
	expect(list.find((s) => s.id === ordinary.id)?.factory).toBeUndefined();
	await api.close();

	// A restart reopens the saved session as a Factory session, not an ordinary editing one.
	api = await serve();
	try {
		expect(await (await api.call("/" + id)).json()).toMatchObject({ agent: "fpga", factory: true });
		const before = systems.length;
		expect((await api.call(`/${id}/message`, "POST", { text: "How deep is the FIFO?" })).status).toBe(200);
		await expect.poll(() => systems.length, { timeout: 60000 }).toBeGreaterThan(before);
		expect(systems.at(-1)).toContain("## FPGA Factory");
		expect(systems.at(-1)).not.toContain("\n- write_file:");
		expect(await readdir(path.join(root, "runs", "workflow-runs")).catch(() => [])).toHaveLength(0);
	} finally {
		await api.close();
	}
}, 120000);

it("goes from the Work choice through the session route to one prepared run on the nested FIFO project", async () => {
	// The web module is loaded untyped: root tsc has no DOM types for the web code it imports.
	const webChoice = "../web/src/agent-choice.ts";
	const { FACTORY_CHOICE, sessionChoice, workChoices } = await import(webChoice) as {
		FACTORY_CHOICE: string;
		sessionChoice: (choice: string) => { agent: string; factory?: true };
		workChoices: (agents: { id: string; name: string; tools: string[] }[], selected: string, language: "en" | "ja") => { value: string }[];
	};
	const { createAppServer } = await import("../src/server/http.ts");
	const { loadAgent } = await import("../src/agent.ts");
	const fpga = await loadAgent(path.join(root, "agents", "fpga"));
	expect(workChoices([{ id: "fpga", name: "FPGA agent", tools: fpga.agentFile.tools }], "fpga", "en").map((c) => c.value)).toContain(FACTORY_CHOICE);
	const model = chatModel([`@tool run_workflow\ntask: ${english}\n@end`]);
	const engine = createEngine({ root, defaultFolder: folder, fetchFn: model.fetchFn });
	const server = createAppServer(engine, { runsDirs: [path.join(root, "runs")] });
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/sessions`;
	const post = (route: string, body: unknown) => fetch(base + route, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
	try {
		const { id } = await (await post("", { ...sessionChoice(FACTORY_CHOICE), server: "local", folder, askFirst: false })).json() as { id: string };
		const top = await readFile(path.join(folder, "hw", "rtl", "stream_top.sv"), "utf8");
		expect((await post(`/${id}/message`, { text: "x", request: 5 })).status).toBe(400);
		// A routed run waits for the plan card even with approval off; Work approves it through the resolve route.
		const stream = (await fetch(`${base}/${id}/events`)).body!.getReader();
		const card = (async () => {
			let buffer = "";
			for (;;) {
				const { value, done } = await stream.read();
				if (done) return undefined;
				buffer += new TextDecoder().decode(value);
				for (const line of buffer.split("\n").filter((l) => l.startsWith("data: "))) {
					const event = JSON.parse(line.slice(6)) as { type: string; id: string; label?: string; state?: string };
					if (event.type === "proposal" && event.label === "Run factory task" && event.state === "pending") return event.id;
				}
			}
		})();
		expect((await post(`/${id}/message`, { text: `Current file: hw/rtl/sync_fifo.sv\n\n${english}`, request: english })).status).toBe(200);
		const proposalId = await card;
		await stream.cancel();
		expect((await post(`/${id}/resolve`, { proposalId, accept: true })).status).toBe(200);
		await expect.poll(async () => readdir(path.join(root, "runs", "workflow-runs")).catch(() => []), { timeout: 60000 }).toHaveLength(1);
		const runDir = path.join(root, "runs", "workflow-runs", (await readdir(path.join(root, "runs", "workflow-runs")))[0]!);
		await expect.poll(async () => (JSON.parse(await readFile(path.join(runDir, "run.json"), "utf8")) as { status: string }).status, { timeout: 90000 }).not.toBe("running");
		// Reopening the session does not dispatch again, and the project is untouched before any apply.
		await new Promise((resolve) => setTimeout(resolve, 500));
		expect(await readdir(path.join(root, "runs", "workflow-runs"))).toHaveLength(1);
		expect(await readFile(path.join(folder, "hw", "rtl", "stream_top.sv"), "utf8")).toBe(top);
	} finally {
		server.closeAllConnections();
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
}, 120000);

// REL3-H1/H2: a stopping point in the user's words is shown on the plan card and enforced by the run.
it.each([
	["English", "Change the FIFO depth to 32. Stop after the RTL edit and show the diff.", undefined],
	["Japanese", "FIFO の深さを 32 に変更してください。RTL の編集後に停止して差分を見せてください。", "ja" as const],
])("stops after the RTL edit when the user asks (%s)", async (_locale, request, language) => {
	const { model, cards, steps, runs } = await factoryTurn(["Stopped as asked."], request, { language });
	expect(cards.map((c) => c.label)).toEqual(["Run factory task"]);
	expect(cards[0]!.command).toContain(language ? "停止位置: Change sync_fifo（implement）の後。" : "Stops after: Change sync_fifo (implement).");
	expect(runs).toHaveLength(1);
	const saved = JSON.parse(await readFile(path.join(root, "runs", "workflow-runs", runs[0]!, "run.json"), "utf8")) as { state: { status: string; stoppedAtStep?: number; verifiedCandidate?: unknown; steps: { stepId: string; status: string }[] } };
	expect(saved.state.status).toBe("stopped");
	expect(saved.state.verifiedCandidate).toBeUndefined();
	const ran = saved.state.steps.filter((s) => s.status !== "waiting" && s.status !== "skipped").map((s) => s.stepId);
	expect(ran).not.toContain("testbench");
	expect(ran).not.toContain("acceptance");
	expect(ran).not.toContain("review");
	// Only the implementer worked: no test writer or reviewer.
	expect(model.workers()).toBeGreaterThan(0);
	const result = String(steps.find((s) => s.tool === "run_workflow")?.result);
	expect(result).toMatch(/Stopped after Change sync_fifo \(implement\) as requested\./);
	expect(result).toMatch(/Not run yet: testbench, regression, acceptance, review\./);
	expect(result).toContain(`Run: ${runs[0]}`);
}, 180000);


// REL3-H1/H3: continuing a stopped run reuses its candidate and runs only the next approved stage.
describe("continuing a stopped factory run", () => {
	const stopRequest = "Change the FIFO depth to 32. Stop after the RTL edit and show the diff.";
	const savedRun = async (id: string) => JSON.parse(await readFile(path.join(root, "runs", "workflow-runs", id, "run.json"), "utf8")) as { state: { status: string; round: number; steps: { stepId: string; status: string; round: number }[]; factory?: { workspace: string } } };
	it.each([
		["English", "Continue through simulation only."],
		["Japanese", "シミュレーションまで続けて停止してください。"],
	])("runs the simulation checks on the same candidate and stops before review (%s)", async (_locale, next) => {
		const f = await openFactory(["Stopped.", "Continued."]);
		await f.turn(f.session, stopRequest);
		const [id] = await readdir(path.join(root, "runs", "workflow-runs"));
		const first = await savedRun(id!);
		const implemented = first.state.steps.find((s) => s.stepId === "implement")!;
		const workersBefore = f.model.workers();
		await f.turn(f.session, next);
		// The same run and candidate: no second run, and the implementer did not run again.
		expect(await f.runs()).toBe(1);
		const card = f.cards.at(-1)!;
		expect(card.label).toBe("Run factory task");
		expect(card.command).toContain(`Continues run ${id} on the same candidate`);
		expect(card.command).toContain("Through: Check the requested change (acceptance).");
		const after = await savedRun(id!);
		expect(after.state.factory?.workspace).toBe(first.state.factory?.workspace);
		expect(after.state.steps.find((s) => s.stepId === "implement")).toMatchObject({ status: implemented.status, round: implemented.round });
		expect(after.state.steps.find((s) => s.stepId === "testbench")?.status).not.toBe("waiting");
		expect(after.state.steps.find((s) => s.stepId === "review")?.status).toBe("waiting");
		expect(f.model.workers()).toBeGreaterThan(workersBefore);
		expect(f.cards.map((c) => c.label)).not.toContain("Apply verified changes");
	}, 240000);

	// REL3-H2: "through simulation only" runs the remaining checks once. A failing check stops; it never re-runs the edit.
	it("stops on a failing check instead of repairing outside the approved continuation", async () => {
		const failing = "module acceptance_tb; initial begin $display(\"FAIL: depth\"); $fatal(1, \"FAIL: depth\"); end endmodule";
		const worker = (messages: Array<{ role: string; content: string }>) => {
			const last = messages.at(-1)!;
			if (last.role !== "user" || !/Write one self-checking SystemVerilog bench/.test(messages.map((m) => m.content).join("\n"))) return undefined;
			return messages.some((m) => m.role === "assistant") ? "Done." : `@tool write_file\npath: factory/tests/acceptance_tb.sv\n---\n${failing}\n@end`;
		};
		const f = await openFactory(["Stopped.", "Continued."], { worker });
		await f.turn(f.session, stopRequest);
		const [id] = await readdir(path.join(root, "runs", "workflow-runs"));
		const implemented = (await savedRun(id!)).state.steps.find((s) => s.stepId === "implement")!;
		await f.turn(f.session, "Continue through simulation only.");
		const after = await savedRun(id!);
		expect(after.state.steps.find((s) => s.stepId === "testbench")?.status).toBe("passed");
		expect(after.state.steps.find((s) => s.stepId === "implement")).toMatchObject({ status: implemented.status, round: implemented.round });
		expect(after.state.status).toBe("failed");
		expect((after as unknown as { state: { log: string[] } }).state.log.join("\n")).toMatch(/outside the approved steps/);
	}, 240000);

	// REL3-H3: the stopped run belongs to the session, not to the app process: reopening the session can continue it.
	it("continues the same run after the app restarts", async () => {
		const f = await openFactory(["Stopped."]);
		await f.turn(f.session, stopRequest);
		const [id] = await readdir(path.join(root, "runs", "workflow-runs"));
		const implemented = (await savedRun(id!)).state.steps.find((s) => s.stepId === "implement")!;
		const g = await openFactory(["Continued."], { id: f.session.id });
		await g.turn(g.session, "Continue through simulation only.");
		expect(await g.runs()).toBe(1);
		expect(g.cards.at(-1)?.command).toContain(`Continues run ${id} on the same candidate`);
		const after = await savedRun(id!);
		expect(after.state.steps.find((s) => s.stepId === "implement")).toMatchObject({ status: implemented.status, round: implemented.round });
		expect(after.state.steps.find((s) => s.stepId === "testbench")?.status).not.toBe("waiting");
	}, 240000);

	// REL3-H3: "retry the failed step" reruns only that step on the same candidate; completed work and repairs do not run.
	it.each([
		["English", "Retry the failed step."],
		["Japanese", "失敗したステップを再試行してください。"],
	])("retries only the failed step of the same run (%s)", async (_locale, retry) => {
		const failing = "module acceptance_tb; initial begin $display(\"FAIL: depth\"); $fatal(1, \"FAIL: depth\"); end endmodule";
		const worker = (messages: Array<{ role: string; content: string }>) => {
			const last = messages.at(-1)!;
			if (last.role !== "user" || !/Write one self-checking SystemVerilog bench/.test(messages.map((m) => m.content).join("\n"))) return undefined;
			return messages.some((m) => m.role === "assistant") ? "Done." : `@tool write_file\npath: factory/tests/acceptance_tb.sv\n---\n${failing}\n@end`;
		};
		const f = await openFactory(["Stopped.", "Failed.", "Retried."], { worker });
		await f.turn(f.session, stopRequest);
		const [id] = await readdir(path.join(root, "runs", "workflow-runs"));
		await f.turn(f.session, "Continue through simulation only.");
		const failed = await savedRun(id!);
		expect(failed.state.status).toBe("failed");
		const workersBefore = f.model.workers();
		await f.turn(f.session, retry);
		expect(await f.runs()).toBe(1);
		expect(f.cards.at(-1)?.command).toContain(`Retries run ${id} on the same candidate`);
		const after = await savedRun(id!);
		for (const step of failed.state.steps.filter((s) => s.status === "passed")) expect(after.state.steps.find((s) => s.stepId === step.stepId)).toMatchObject({ status: "passed", round: step.round });
		expect(f.model.workers()).toBe(workersBefore);
		expect((after as unknown as { state: { log: string[] } }).state.log.join("\n")).toMatch(/Retrying Check the requested change/);
	}, 240000);

	it("refuses to continue after the project changed", async () => {
		const f = await openFactory(["Stopped.", "Not continued."]);
		await f.turn(f.session, stopRequest);
		const [id] = await readdir(path.join(root, "runs", "workflow-runs"));
		const fifo = path.join(folder, "hw", "rtl", "sync_fifo.sv");
		await writeFile(fifo, (await readFile(fifo, "utf8")) + "\n// edited by the user\n");
		await f.turn(f.session, "Continue through simulation only.");
		expect(f.calls(f.session).at(-1)?.result).toMatch(/hw\/rtl\/sync_fifo\.sv changed since the candidate was created/);
		expect((await savedRun(id!)).state.steps.find((s) => s.stepId === "testbench")?.status).toBe("waiting");
	}, 240000);

	it("says there is nothing to continue when no run stopped", async () => {
		const f = await openFactory(["Nothing to continue."]);
		await f.turn(f.session, "Continue through simulation only.");
		expect(f.calls(f.session).at(-1)?.result).toMatch(/no stopped or paused factory run in this session/i);
		expect(await f.runs()).toBe(0);
	});

	it("retries nothing when the last run did not fail", async () => {
		const f = await openFactory(["Stopped.", "Nothing to retry."]);
		await f.turn(f.session, stopRequest);
		const [id] = await readdir(path.join(root, "runs", "workflow-runs"));
		const before = await savedRun(id!);
		await f.turn(f.session, "Retry the failed step.");
		expect(f.calls(f.session).at(-1)?.result).toMatch(/did not fail, so there is no failed step to retry/);
		expect((await savedRun(id!)).state.steps).toEqual(before.state.steps);
	}, 240000);
});

// REL3-H3: while a factory run is working, "Status" and "Cancel" act on that run at once instead of waiting for it to end.
describe("controlling a running factory task from chat", () => {
	it.each([
		["English", "Pause", "Continue."],
		["Japanese", "一時停止", "続けてください。"],
	])("pauses after the working step and continues the same run (%s)", async (_locale, pause, resume) => {
		let release!: () => void;
		const blocked = new Promise<void>((resolve) => { release = resolve; });
		let started!: () => void;
		const working = new Promise<void>((resolve) => { started = resolve; });
		const worker = async () => { started(); await blocked; return "Done."; };
		const f = await openFactory(["Paused.", "Continued."], { worker });
		const idle = f.turn(f.session, english);
		await working;
		f.session.send(pause);
		const note = f.session.events.filter((e) => e.type === "note").at(-1) as { text: string } | undefined;
		expect(note?.text).toMatch(/pause|一時停止/i);
		release();
		await idle;
		const [id] = await readdir(path.join(root, "runs", "workflow-runs"));
		const paused = JSON.parse(await readFile(path.join(root, "runs", "workflow-runs", id!, "run.json"), "utf8")) as { state: { status: string; current: string; steps: { stepId: string; status: string; round: number }[] } };
		expect(paused.state.status).toBe("paused");
		const done = paused.state.steps.filter((s) => s.status === "passed");
		expect(done.length).toBeGreaterThan(0);
		await f.turn(f.session, resume);
		expect(await f.runs()).toBe(1);
		expect(f.cards.at(-1)?.command).toContain(`Continues run ${id} on the same candidate`);
		const after = JSON.parse(await readFile(path.join(root, "runs", "workflow-runs", id!, "run.json"), "utf8")) as typeof paused;
		for (const step of done) expect(after.state.steps.find((s) => s.stepId === step.stepId)).toMatchObject({ status: "passed", round: step.round });
		expect(after.state.steps.find((s) => s.stepId === paused.state.current)?.status).not.toBe("waiting");
	}, 240000);

	it.each([
		["English", "Status", "Cancel"],
		["Japanese", "進捗", "キャンセル"],
	])("reports status read-only and cancels the same run (%s)", async (_locale, status, cancel) => {
		let release!: () => void;
		const blocked = new Promise<void>((resolve) => { release = resolve; });
		let started!: () => void;
		const working = new Promise<void>((resolve) => { started = resolve; });
		const worker = async () => { started(); await blocked; return "Done."; };
		const f = await openFactory(["Started.", "Cancelled as asked."], { worker });
		const idle = f.turn(f.session, english);
		await working;
		const before = f.model.workers();
		f.session.send(status);
		const note = f.session.events.filter((e) => e.type === "note").at(-1) as { text: string } | undefined;
		expect(note?.text).toMatch(/Factory run .+: running · Change sync_fifo/);
		const [id] = await readdir(path.join(root, "runs", "workflow-runs"));
		f.session.send(cancel);
		await expect.poll(async () => JSON.parse(await readFile(path.join(root, "runs", "workflow-runs", id!, "run.json"), "utf8")).state.status, { timeout: 10000 }).toBe("stopped");
		release();
		await idle;
		expect(f.model.workers()).toBe(before);
		expect(await f.runs()).toBe(1);
	}, 120000);
});

// REL3-H lint: a lint-only request runs one harness lint step on the copy. No worker, bench or simulation runs.
describe("lint-only factory requests", () => {
	it.each([
		["English", "Lint sync_fifo with Verilator only. Do not edit."],
		["Japanese", "sync_fifo を Verilator で lint のみ実行してください。変更はしないでください。"],
	])("runs only the Verilator lint step when the request names it (%s)", async (_locale, request) => {
		const f = await openFactory(["Linted."]);
		const fifo = path.join(folder, "hw", "rtl", "sync_fifo.sv");
		const source = await readFile(fifo, "utf8");
		await f.turn(f.session, request);
		expect(f.cards.at(-1)?.label).toBe("Run factory task");
		expect(f.cards.at(-1)?.command).toMatch(/Lint only/);
		expect(f.model.workers()).toBe(0);
		const [id] = await readdir(path.join(root, "runs", "workflow-runs"));
		const saved = JSON.parse(await readFile(path.join(root, "runs", "workflow-runs", id!, "run.json"), "utf8")) as { state: { steps: { stepId: string; text: string }[] } };
		expect(saved.state.steps.map((s) => s.stepId)).toEqual(["lint"]);
		const text = saved.state.steps[0]!.text;
		expect(text).toMatch(/Tools: /);
		expect(text).toMatch(/Lint only: nothing was compiled, simulated, synthesized, implemented or changed/);
		// The real machine decides whether Verilator ran; when it is missing it is reported, never passed silently.
		if (!/Tools: verilator/.test(text)) expect(text).toContain("Unavailable: verilator");
		expect(await readFile(fifo, "utf8")).toBe(source);
		expect(f.cards.map((c) => c.label)).not.toContain("Apply verified changes");
	}, 120000);
});

// REL3-H lint: for a Vivado project, lint defaults to the native Vivado RTL linter, run once on the candidate copy.
describe("native Vivado lint in the Factory", () => {
	it.each([
		["English, default engine", "Lint sync_fifo only. Do not edit."],
		["English, named engine", "Run Vivado lint only on sync_fifo."],
		["Japanese, named engine", "sync_fifo の Vivado の RTL リントのみ実行してください。"],
	])("runs only synth_design -lint and reports the violation (%s)", async (_name, request) => {
		const tools = await mkdtemp(path.join(tmpdir(), "fake-vivado-"));
		const log = path.join(tools, "calls.jsonl");
		const fake = path.join(tools, process.platform === "win32" ? "vivado.cmd" : "vivado");
		const script = path.join(import.meta.dirname, "fixtures", "vivado-lint", "fake-vivado.mjs");
		await writeFile(fake, process.platform === "win32" ? `@node "${script}" %*\r\n` : `#!/bin/sh\nexec node "${script}" "$@"\n`, { mode: 0o755 });
		vi.stubEnv("VIVADO_BIN", fake);
		vi.stubEnv("FAKE_VIVADO_LOG", log);
		vi.stubEnv("FAKE_VIVADO_TRANSCRIPT", path.join(import.meta.dirname, "fixtures", "vivado-lint", "faulty.log"));
		try {
			const f = await openFactory(["Linted."]);
			const fifo = path.join(folder, "hw", "rtl", "sync_fifo.sv");
			const source = await readFile(fifo, "utf8");
			await f.turn(f.session, request);
			expect(f.cards.at(-1)?.command).toMatch(/Native Vivado RTL lint \(synth_design -lint\) of sync_fifo/);
			expect(f.model.workers()).toBe(0);
			const calls = (await readFile(log, "utf8")).trim().split("\n").map((line) => JSON.parse(line) as { args: string[]; tcl: string });
			expect(calls).toHaveLength(1);
			expect(calls[0]!.tcl).toMatch(/^synth_design -top \$top -part \$part -lint$/m);
			expect(calls[0]!.args.slice(-2)[1]).toBe("sync_fifo");
			// The candidate copy, never the open project.
			expect(path.resolve(calls[0]!.args.at(-2)!).startsWith(path.resolve(folder))).toBe(false);
			const [id] = await readdir(path.join(root, "runs", "workflow-runs"));
			const saved = JSON.parse(await readFile(path.join(root, "runs", "workflow-runs", id!, "run.json"), "utf8")) as { state: { status: string; steps: { stepId: string; status: string; text: string }[] } };
			expect(saved.state.steps.map((s) => [s.stepId, s.status])).toEqual([["lint", "failed"]]);
			expect(saved.state.steps[0]!.text).toContain("hw/rtl/sync_fifo.sv:34: vivado:ASSIGN-6 WARNING: Signal 'narrow' was assigned but not read. (hierarchy sync_fifo, narrow)");
			expect(saved.state.steps[0]!.text).toContain("Result: 1 linter message(s).");
			expect(await readFile(fifo, "utf8")).toBe(source);
		} finally {
			vi.unstubAllEnvs();
			await rm(tools, { recursive: true, force: true });
		}
	}, 120000);
});

// REL3-H1 stage exclusions through chat: the preview states the exclusion and nothing outside it runs.
describe("lint and simulation without edits", () => {
	it.each([
		["English, clean", "Run lint and simulation only on sync_fifo. Do not edit.", true],
		["Japanese, clean", "sync_fifo のリントとシミュレーションのみ実行してください。変更はしないでください。", true],
		["English, lint failure", "Run lint and simulation only on sync_fifo. Do not edit.", false],
		["Japanese, lint failure", "sync_fifo のリントとシミュレーションのみ実行してください。変更はしないでください。", false],
	])("runs simulation only after lint passes (%s)", async (_locale, request, clean) => {
		const tools = await mkdtemp(path.join(tmpdir(), "fake-vivado-combined-"));
		vi.stubEnv("FAKE_VIVADO_LOG", path.join(tools, "calls.jsonl"));
		const fake = path.join(tools, process.platform === "win32" ? "vivado.cmd" : "vivado");
		const script = path.join(import.meta.dirname, "fixtures", "vivado-lint", "fake-vivado.mjs");
		await writeFile(fake, process.platform === "win32" ? `@node "${script}" %*\r\n` : `#!/bin/sh\nexec node "${script}" "$@"\n`, { mode: 0o755 });
		vi.stubEnv("VIVADO_BIN", fake);
		vi.stubEnv("FAKE_VIVADO_TRANSCRIPT", path.join(import.meta.dirname, "fixtures", "vivado-lint", clean ? "clean.log" : "faulty.log"));
		try {
			const before = await readFile(path.join(folder, "hw/tb/tb_stream_top.sv"), "utf8");
			const f = await openFactory(["Checked."]);
			await f.turn(f.session, request);
			expect(f.model.workers()).toBe(0);
			expect(f.cards.map((c) => c.label)).not.toContain("Apply verified changes");
			const [id] = await readdir(path.join(root, "runs/workflow-runs"));
			const saved = JSON.parse(await readFile(path.join(root, "runs/workflow-runs", id!, "run.json"), "utf8"));
			expect(saved.state.steps.filter((s: { status: string }) => ["passed", "failed"].includes(s.status)).map((s: { stepId: string }) => s.stepId)).toEqual(clean ? ["lint", "regression"] : ["lint"]);
			if (clean) expect(saved.state.steps.find((s: { stepId: string }) => s.stepId === "regression").text).toContain("PASS: 16 words in order");
			expect(await readFile(path.join(folder, "hw/tb/tb_stream_top.sv"), "utf8")).toBe(before);
		} finally { vi.unstubAllEnvs(); await rm(tools, { recursive: true, force: true }); }
	});
});

describe("stage exclusions in Factory chat", () => {
	it.each([
		["English", "Run synthesis on stream_top, no bitstream."],
		["Japanese", "stream_top の論理合成のみ。ビットストリームは生成しないで。"],
	])("previews synthesis only with the exclusion and builds nothing more (%s)", async (_locale, request) => {
		vi.stubEnv("VIVADO_BIN", path.join(folder, "no-vivado.bat"));
		try {
			const f = await openFactory(["Built."]);
			await f.turn(f.session, request);
			expect(f.cards.at(-1)?.label).toBe("Run factory task");
			expect(f.cards.at(-1)?.command).toMatch(/Vivado synthesis with the project's own active runs/);
			expect(f.cards.at(-1)?.command).toMatch(/Ruled out by the request: bitstream generation/);
			expect(f.model.workers()).toBe(0);
			const [id] = await readdir(path.join(root, "runs", "workflow-runs"));
			const saved = JSON.parse(await readFile(path.join(root, "runs", "workflow-runs", id!, "run.json"), "utf8")) as { state: { steps: { stepId: string; text: string }[] } };
			expect(saved.state.steps.map((s) => s.stepId)).toEqual(["build", "review"]);
			expect(saved.state.steps[0]!.text).toMatch(/UNAVAILABLE: Vivado was not found, so synth did not run/);
			expect(saved.state.steps[0]!.text).not.toMatch(/\bimpl\b|bitstream/);
		} finally {
			vi.unstubAllEnvs();
		}
	});
	it.each([
		["English", "Do not generate a bitstream."],
		["English", "Generate a bitstream for stream_top but skip implementation."],
	])("starts nothing for an exclusion alone or a conflict (%s: %s)", async (_locale, request) => {
		const f = await openFactory(["What should run?"]);
		await f.turn(f.session, request);
		expect(f.cards.some((c) => c.label === "Run factory task")).toBe(false);
		expect(f.model.workers()).toBe(0);
		await expect(readdir(path.join(root, "runs", "workflow-runs"))).rejects.toThrow();
	});
});

// REL3-J: a plan handed over from an FPGA Agent session is context. Only the task the user sent decides what runs.
describe("plan handed over from an FPGA Agent session", () => {
	it.each([
		["English", "Lint sync_fifo only. Do not edit."],
		["Japanese", "sync_fifo の lint のみ実行してください。変更はしないでください。"],
	])("runs only the sent task, not actions named in the findings (%s)", async (_locale, task) => {
		const { handoffContext } = await import("../web/src/work/factory-handoff.ts");
		const context = handoffContext({ source: "agent-session", sourceTitle: "FIFO depth", folder, turnId: "a2", task, findings: "1. Change DEPTH to 32 in hw/rtl/sync_fifo.sv.\n2. Generate the bitstream for stream_top." });
		const f = await openFactory(["Linted."]);
		const fifo = path.join(folder, "hw", "rtl", "sync_fifo.sv");
		const source = await readFile(fifo, "utf8");
		// A nonexistent override falls back to the host installation; use an executable unavailable fixture.
		const unavailable = path.join(folder, process.platform === "win32" ? "unavailable-vivado.cmd" : "unavailable-vivado");
		await writeFile(unavailable, process.platform === "win32" ? "@echo ERROR: Vivado unavailable in this fixture\r\n@exit /b 1\r\n" : "#!/bin/sh\necho 'ERROR: Vivado unavailable in this fixture'\nexit 1\n", { mode: 0o755 });
		vi.stubEnv("VIVADO_BIN", unavailable);
		try {
			await f.turn(f.session, `Earlier session "${context.title}":\n${context.summary}\n\n${task}`, task);
		} finally {
			vi.unstubAllEnvs();
		}
		expect(f.cards.at(-1)?.command).toMatch(/Lint only/);
		expect(f.cards.at(-1)?.command).not.toMatch(/bitstream|\b32\b/i);
		expect(f.model.workers()).toBe(0);
		const [id] = await readdir(path.join(root, "runs", "workflow-runs"));
		const saved = JSON.parse(await readFile(path.join(root, "runs", "workflow-runs", id!, "run.json"), "utf8")) as { state: { steps: { stepId: string }[] } };
		expect(saved.state.steps.map((s) => s.stepId)).toEqual(["lint"]);
		expect(await readFile(fifo, "utf8")).toBe(source);
	});
});

// REL3-A6 live finding: the chat turn's budget (the fpga agent's maxSeconds) also timed the approved factory run, so a
// local-model run that had just reproduced the defect was cut off mid-repair and its log said "Stopped by you".
it("does not let the chat turn's time limit stop an approved factory run", async () => {
	const file = path.join(root, "agents", "fpga", "agent.json");
	await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, "utf8")), maxSeconds: 3 }));
	const model = chatModel(["The factory task finished."], async () => { await new Promise((resolve) => setTimeout(resolve, 1200)); return undefined; });
	const engine = createEngine({ root, defaultFolder: folder, fetchFn: model.fetchFn });
	const session = await engine.createSession({ agent: "fpga", factory: true, server: "local", folder, askFirst: true } as Parameters<typeof engine.createSession>[0]);
	const idle = new Promise<void>((resolve) => {
		const off = session.subscribe((event) => {
			if (event.type === "proposal" && event.state === "pending") session.resolve(event.id, event.label !== "Apply verified changes");
			if (event.type === "status" && event.state === "idle") { off(); resolve(); }
		});
	});
	const started = Date.now();
	session.send(english);
	await idle;
	expect(model.workers()).toBeGreaterThan(2);
	expect(Date.now() - started).toBeGreaterThan(4000);
	const notes = session.events.filter((e) => e.type === "note").map((e) => String((e as { text: unknown }).text));
	expect(notes.join("\n")).not.toMatch(/Ended: time/);
	const runs = await readdir(path.join(root, "runs", "workflow-runs"));
	const saved = JSON.parse(await readFile(path.join(root, "runs", "workflow-runs", runs[0]!, "run.json"), "utf8")) as { state: { status: string; log: string[] } };
	expect(saved.state.status).not.toBe("stopped");
	expect(saved.state.log.join("\n")).not.toMatch(/Stopped by you/);
}, 60000);
