// REL3-A6 A: when a request names a wrapper but describes a child definition, the Factory session asks which to change.
// The next request may continue the task only with an offered target that the user's reply names; the plan card then
// shows the chosen scope for approval.
import { cp, mkdtemp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createEngine } from "../src/engine.ts";
import type { SessionEvent } from "../src/shared/api.ts";

const fixture = path.resolve(import.meta.dirname, "fixtures", "projects", "fifo-active-srcset");
let root: string;
let folder: string;
beforeEach(async () => {
	root = await mkdtemp(path.join(tmpdir(), "factory-target-"));
	folder = path.join(root, "project");
	await cp(fixture, folder, { recursive: true });
	await cp(path.resolve("agents"), path.join(root, "agents"), { recursive: true });
	await writeFile(path.join(root, "config.json"), JSON.stringify({ servers: { local: { model: "test-model", baseUrl: "http://fake" } } }));
});
afterEach(async () => { await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });

type FactorySession = Awaited<ReturnType<ReturnType<typeof createEngine>["createSession"]>> & { send(text: string, request?: string): void };

async function openFactory(replies: string[]) {
	const fetchFn = async (_url: unknown, init?: RequestInit) => {
		const body = JSON.parse(String(init?.body)) as { messages: Array<{ role: string; content: string }> };
		const content = (body.messages[0]?.content ?? "").includes("## FPGA Factory") ? replies.shift() ?? "Done." : "Done.";
		return Response.json({ choices: [{ message: { content }, finish_reason: "stop" }] });
	};
	const engine = createEngine({ root, defaultFolder: folder, fetchFn });
	const session = await engine.createSession({ agent: "fpga", factory: true, server: "local", folder, askFirst: false } as Parameters<typeof engine.createSession>[0]) as FactorySession;
	const cards: string[] = [];
	session.subscribe((event) => {
		if (event.type === "proposal" && event.state === "pending") {
			cards.push(event.command ?? "");
			session.resolve(event.id, event.label === "Apply verified changes" ? false : true);
		}
	});
	const turn = async (text: string) => {
		const idle = new Promise<void>((resolve) => { const off = session.subscribe((e) => { if (e.type === "status" && e.state === "idle") { off(); resolve(); } }); });
		session.send(text);
		await idle;
	};
	const runs = async () => (await readdir(path.join(root, "runs", "workflow-runs")).catch(() => [])).length;
	const results = () => session.events.filter((e): e is Extract<SessionEvent, { type: "step" }> => e.type === "step" && e.tool === "run_workflow").map((e) => e.result ?? "");
	return { turn, runs, results, cards };
}
const call = (task: string, target?: string) => `@tool run_workflow\ntask: ${task}\n${target ? `target: ${target}\n` : ""}@end`;

describe.each([
	["English", "The FIFO in stream_top holds only 15 words instead of 16. Fix it and run synthesis only.", "Change the child, stream_top.u_fifo."],
	["Japanese", "stream_top の FIFO が 16 ワードではなく 15 ワードしか保持しません。修正して、合成のみ実行してください。", "u_fifo の sync_fifo を修正してください。"],
])("choosing the child definition (%s)", (_locale, request, answer) => {
	it("starts nothing until the user names the child; the plan card shows the chosen scope", async () => {
		const f = await openFactory([call(request), "Which one?", call(request, "stream_top.u_fifo"), "Done."]);
		await f.turn(request);
		expect(await f.runs()).toBe(0);
		expect(f.cards).toHaveLength(0);
		await f.turn(answer);
		expect(f.cards).toHaveLength(1);
		expect(f.cards[0]).toContain("Scope: the child definition chosen by the user, stream_top → u_fifo → sync_fifo. stream_top stays the build top.");
		expect(f.cards[0]).toContain("May change: hw/rtl/sync_fifo.sv");
		expect(await f.runs()).toBe(1);
	}, 180000);
	it("refuses a child the user did not name", async () => {
		const f = await openFactory([call(request), "Which one?", call(request, "stream_top.u_fifo")]);
		await f.turn(request);
		await f.turn(request.startsWith("The") ? "Go ahead." : "進めてください。");
		expect(await f.runs()).toBe(0);
		expect(f.results().at(-1)).toMatch(/does not name stream_top.u_fifo/);
	}, 180000);
});
