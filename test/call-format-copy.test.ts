import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseReply } from "../src/protocol.ts";
import { createSession } from "../src/session.ts";

const tempDirs: string[] = [];
async function makeTempDir(prefix: string): Promise<string> {
	const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}
afterEach(async () => { await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true }))); });

describe("a call written with the tool list's own words", () => {
	it("reads 'then a --- line and <text>' as the --- line and the body", () => {
		const reply = parseReply("@tool ask_user\nassumption: use A\nthen a --- line and Which project: A or B?\n@end");
		expect(reply.kind).toBe("call");
		if (reply.kind !== "call") return;
		expect(reply.call).toEqual({ name: "ask_user", args: { assumption: "use A" }, body: "Which project: A or B?" });
	});
	it("keeps that phrase when it is inside a body", () => {
		const reply = parseReply("@tool write_file\npath: n.md\n---\nthen a --- line and more\n@end");
		expect(reply.kind === "call" && reply.call.body).toBe("then a --- line and more");
	});
});

describe("a chat session's error for a wrongly written call", () => {
	it("shows that tool's exact call format, as the workflow path does", async () => {
		const dir = await makeTempDir("fmt-chat-");
		const runsDir = await makeTempDir("fmt-runs-");
		const requests: { role: string; content: string }[][] = [];
		const replies = ["@tool read_file\nbad key!: x\n@end", "Done."];
		const fetchFn: typeof fetch = async (_url, init) => {
			const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: { role: string; content: string }[] };
			requests.push(body.messages ?? []);
			const text = replies[Math.min(requests.length - 1, replies.length - 1)]!;
			const stream = new ReadableStream({
				start(controller) {
					controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 2 } })}\n\n`));
					controller.enqueue(new TextEncoder().encode("data: [DONE]\n\n"));
					controller.close();
				},
			});
			return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
		};
		const session = await createSession({
			id: "s-fmt", agentDir: path.resolve("agents/fpga"), workspace: dir,
			server: { baseUrl: "http://127.0.0.1:1/v1", model: "m" }, commands: { compile: [], simulate: [] },
			runsDir, askFirst: false, mode: "act", ipPins: false, fetchFn,
		});
		session.send("read it");
		for (let waited = 0; requests.length < 2 && waited < 8000; waited += 25) await new Promise((r) => setTimeout(r, 25));
		await session.close();
		const second = JSON.stringify(requests[1] ?? []);
		expect(second).toContain("Use this exact call format for read_file");
	});
});
