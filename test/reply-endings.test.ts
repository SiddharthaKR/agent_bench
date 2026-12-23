// Replies must never be dropped quietly: each way a reply can end is either acted on or shown to the user.
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createSession } from "../src/session.ts";
import type { SessionEvent } from "../src/shared/api.ts";
import type { Session } from "../src/shared/engine.ts";
import type { Exec } from "../src/types.ts";

let root: string;
beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), "ab-endings-")); });
afterEach(async () => { await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

type Answer = { content: string; finish: string; reasoning?: string };
function fakeModel(answers: Answer[]) {
	const requests: { messages: { role: string; content: string }[] }[] = [];
	const fetchFn = (async (_url: unknown, init?: { body?: unknown }) => {
		requests.push(JSON.parse(String(init?.body)));
		const a = answers[requests.length - 1] ?? { content: "Done.", finish: "stop" };
		return new Response(JSON.stringify({ choices: [{ message: { content: a.content, ...(a.reasoning ? { reasoning: a.reasoning } : {}) }, finish_reason: a.finish }], usage: { prompt_tokens: 5, completion_tokens: 5 } }), { headers: { "content-type": "application/json" } });
	}) as unknown as typeof fetch;
	return { fetchFn, requests };
}
const exec: Exec = async () => ({ code: 0, stdout: "", stderr: "", timedOut: false, notFound: false });

async function run(answers: Answer[]) {
	const agentDir = path.join(root, "agent");
	const workspace = path.join(root, "work");
	await mkdir(agentDir, { recursive: true });
	await mkdir(workspace, { recursive: true });
	await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "General", tools: ["read_file"] }));
	await writeFile(path.join(agentDir, "prompt.md"), "You help.\n");
	const model = fakeModel(answers);
	const session = await createSession({ id: "s", agentDir, workspace, server: { baseUrl: "http://fake/v1", model: "fake" }, commands: { compile: ["iverilog"], simulate: ["vvp"] }, runsDir: path.join(root, "runs"), askFirst: false, exec, fetchFn: model.fetchFn });
	let worked = false;
	const idle = new Promise<void>((resolve) => {
		const off = session.subscribe((e) => {
			if (e.type !== "status") return;
			if (e.state !== "idle") worked = true;
			if (worked && e.state === "idle") { off(); resolve(); }
		});
	});
	session.send("what is in the architecture file");
	await idle;
	return { session, model };
}
const events = (session: Session) => session.events as SessionEvent[];

it("does not end the turn when the server says tool_calls but no call came through", async () => {
	const { model } = await run([{ content: "I will start by listing the files.", finish: "tool_calls" }, { content: "Done.", finish: "stop" }]);
	expect(model.requests).toHaveLength(2);
	expect(model.requests[1]!.messages.at(-1)!.content).toMatch(/@tool/);
});

it("tells the user when an answer was cut off at the reply-token limit", async () => {
	const { session } = await run([{ content: "The file explains the request flow and", finish: "length" }]);
	expect(events(session)).toContainEqual(expect.objectContaining({ type: "note", text: expect.stringMatching(/cut off/i) }));
});

it("keeps the model's thinking with a plain answer so the chat can show it", async () => {
	const { session } = await run([{ content: "It describes the parts.", finish: "stop", reasoning: "Read the file, then sum it up." }]);
	expect(events(session)).toContainEqual(expect.objectContaining({ type: "agent", text: "It describes the parts.", thinking: "Read the file, then sum it up." }));
});

// RFSoC board t03 c7880aa4-s2: tb_checks counted d = 5, 6, ... 107 until the reply limit, twice; the reply asked only for
// "less text", so the same count came back. A cut-off body that repeats one step with a counting value says so.
it("names a counting repetition in a cut-off call and asks for a few different cases", async () => {
	const steps = Array.from({ length: 60 }, (_, i) => `\td = ${i + 5}; en = 1; tick;\n\tcheck_hex("q", q, ${i + 5});`).join("\n");
	const { model } = await run([{ content: `@tool read_file\npath: tb.v\n---\n${steps}\n\td = 65; en`, finish: "length" }, { content: "Done.", finish: "stop" }]);
	const reply = model.requests[1]!.messages.at(-1)!.content;
	expect(reply).toContain("was cut off by the reply length limit");
	expect(reply).toContain("Its text repeats one 2-line step 60 times with a counting value");
	expect(reply).toContain("a few different cases");
	// An ordinary long cut-off body keeps the plain message.
	const plain = Array.from({ length: 60 }, (_, i) => `line ${["alpha", "beta", "gamma", "delta"][i % 4]} ${"x".repeat(i)}`).join("\n");
	const { model: other } = await run([{ content: `@tool read_file\npath: tb.v\n---\n${plain}`, finish: "length" }, { content: "Done.", finish: "stop" }]);
	expect(other.requests[1]!.messages.at(-1)!.content).not.toContain("repeats one");
});
