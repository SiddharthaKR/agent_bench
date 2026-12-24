// A question keeps files unchanged. When the model still tries an edit, it is told why the tool is off, not that the
// tool does not exist, and the General agent's instructions carry no advice to edit. Real createSession and the real
// General prompt with a scripted model, EN and JA.
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSession } from "../src/session.ts";

const SOURCE = "module blinker(input wire clk, output reg led);\nalways @(posedge clk) led <= ~led;\nendmodule\n";
const EDIT = "I will add an input.\n@tool edit_text\nfile_path: rtl/blinker.v\nstart_line: 1\ntext: |\n  module blinker(input wire en);\n@end";
const GOOD_EDIT = "@tool edit_text\npath: rtl/blinker.v\nold_text: led <= ~led\nnew_text: led <= 1'b0\n@end";
const MADE_UP = "@tool make_file\npath: rtl/new.v\n@end";
const ANSWER = "The LED toggles at rtl/blinker.v line 2.";

let root: string;
beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), "question-turn-")); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

async function start(replies: string[], options: { language?: "ja"; mode?: "plan" } = {}) {
	const workspace = path.join(root, "work");
	await mkdir(path.join(workspace, "rtl"), { recursive: true });
	await writeFile(path.join(workspace, "rtl", "blinker.v"), SOURCE);
	const agentDir = path.join(root, "agents", "general");
	await cp(path.resolve("agents/general"), agentDir, { recursive: true });
	const requests: { messages: { role: string; content: unknown }[] }[] = [];
	const fetchFn = (async (_u: unknown, init?: { body?: unknown }) => {
		requests.push(JSON.parse(String(init?.body)));
		const content = replies[requests.length - 1] ?? ANSWER;
		return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }] }), { status: 200, headers: { "content-type": "application/json" } });
	}) as unknown as typeof fetch;
	const session = await createSession({
		id: "question-turn", agentDir, workspace, server: { baseUrl: "http://fake/v1", model: "fake" },
		commands: { compile: [], simulate: [] }, runsDir: path.join(root, "runs"), askFirst: true, verifyAfterEdit: false, fetchFn,
		...(options.language ? { responseLanguage: options.language } : {}), ...(options.mode ? { mode: options.mode } : {}),
		exec: async () => ({ code: 0, stdout: "", stderr: "", timedOut: false, notFound: false }),
	});
	const events: { type: string; [k: string]: unknown }[] = [];
	session.subscribe((e) => {
		events.push(e as never);
		if ((e as { type: string }).type === "proposal" && (e as { state?: string }).state === "pending") setTimeout(() => session.resolve((e as unknown as { id: string }).id, true), 0);
	});
	const turn = (text: string) => new Promise<void>((resolve) => {
		let worked = false;
		const off = session.subscribe((event) => {
			if (event.type !== "status") return;
			if (event.state !== "idle") worked = true;
			else if (worked) { off?.(); resolve(); }
		});
		session.send(text, text);
	});
	return { events, requests, turn, source: () => readFile(path.join(workspace, "rtl", "blinker.v"), "utf8") };
}

type Run = Awaited<ReturnType<typeof start>>;
const system = (run: Run, n = 0) => String(run.requests[n]?.messages[0]?.content);
const told = (run: Run, n = 1) => String(run.requests[n]?.messages.at(-1)?.content);
const lastSteps = (run: Run) => [...new Map(run.events.filter((e) => e.type === "step").map((e) => [e.id, e])).values()];

const LANGS = [
	{ lang: "en", language: undefined, question: "Where is the LED toggled?", noEdit: "Check rtl/blinker.v. Do not edit any files.", change: "Change rtl/blinker.v so the LED stays off.",
		explain: /asked for an explanation, not a change\. Nothing was written/, noChange: /asked you not to change anything\. Nothing was written/, plan: /Plan mode is read-only/ },
	{ lang: "ja", language: "ja" as const, question: "LED はどこで反転していますか？", noEdit: "rtl/blinker.v を確認してください。ファイルは変更しないでください。", change: "rtl/blinker.v を LED が常に消灯するように変更してください。",
		explain: /変更ではなく説明を求めています。何も書き込んでいません/, noChange: /何も変更しないように指示しています。何も書き込んでいません/, plan: /計画モードは読み取り専用です/ },
];

describe.each(LANGS)("[$lang] a tool that is off for this turn", ({ language, question, noEdit, change, explain, noChange, plan }) => {
	const opts = language ? { language } : {};

	it("gives the reason after an edit attempt on a question, and the turn still ends with the answer", async () => {
		const run = await start([EDIT, ANSWER], opts);
		await run.turn(question);
		expect(told(run)).toMatch(explain);
		expect(told(run)).not.toContain("There is no tool named");
		expect(told(run)).not.toContain("Write the call again");
		expect(lastSteps(run).map((s) => [s.tool, s.status])).toEqual([["edit_text", "blocked"]]);
		expect(run.events.filter((e) => e.type === "agent").at(-1)?.text).toBe(ANSWER);
		expect(await run.source()).toBe(SOURCE);
	});

	it("gives the no-change and plan reasons", async () => {
		const quiet = await start([EDIT, ANSWER], opts);
		await quiet.turn(noEdit);
		expect(told(quiet)).toMatch(noChange);
		const planned = await start([EDIT, ANSWER], { ...opts, mode: "plan" });
		await planned.turn(change);
		expect(told(planned)).toMatch(plan);
		expect(await planned.source()).toBe(SOURCE);
	});

	it("still reports a made-up tool as unknown", async () => {
		const run = await start([MADE_UP, ANSWER], opts);
		await run.turn(question);
		expect(told(run)).toContain('There is no tool named "make_file"');
		expect(lastSteps(run)[0]?.tool).toBe("unreadable call");
	});

	it("stops a model that keeps sending the same switched-off edit", async () => {
		const run = await start(Array.from({ length: 30 }, () => EDIT), opts);
		await run.turn(question);
		expect(run.requests.length).toBeLessThan(10);
		expect(await run.source()).toBe(SOURCE);
	});

	it("drops the editing advice on a question and keeps it, with the tools, when a change is asked for", async () => {
		const run = await start([ANSWER, GOOD_EDIT, "Done."], opts);
		await run.turn(question);
		expect(system(run)).toContain("Answer questions directly and briefly.");
		expect(system(run)).toContain("- read_file: ");
		expect(system(run)).not.toContain("edit_text");
		expect(system(run)).not.toMatch(/focused change|\[needs:/);
		const asked = run.requests.length;
		await run.turn(change);
		expect(system(run, asked)).toContain("- edit_text: ");
		expect(system(run, asked)).toContain("make a focused change");
		expect(system(run, asked)).not.toContain("[needs:");
	});
});
