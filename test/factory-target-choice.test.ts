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

// REL3-A6 K3: reviewed Agent findings sent with the request survive the "which definition?" question. They reach the
// repair worker's task once, never the bench writer, and are withheld when the file changed meanwhile or when the
// next message is a new request.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Workflow } from "../src/shared/api.ts";
import { HANDOFF_FINDINGS_LEAD, formatObserved } from "../src/shared/handoff.ts";

const K3_FINDING = "FINDING-k3: full on line 19 compares the difference against DEPTH - 1.";
async function handoffOf(request: string) {
	const rtl = "hw/rtl/sync_fifo.sv";
	const observed = { [rtl]: createHash("sha256").update(await readFile(path.join(folder, rtl))).digest("hex") };
	return `Earlier session "FPGA Agent: FIFO investigation":\n${[HANDOFF_FINDINGS_LEAD, K3_FINDING, formatObserved(observed)].join("\n\n")}\n\n${request}`;
}
async function openHanded(replies: string[], beforeApprove?: () => Promise<void>) {
	const fetchFn = async (_url: unknown, init?: RequestInit) => {
		const body = JSON.parse(String(init?.body)) as { messages: Array<{ role: string; content: string }> };
		const content = (body.messages[0]?.content ?? "").includes("## FPGA Factory") ? replies.shift() ?? "Done." : "Done.";
		return Response.json({ choices: [{ message: { content }, finish_reason: "stop" }] });
	};
	const engine = createEngine({ root, defaultFolder: folder, fetchFn });
	const session = await engine.createSession({ agent: "fpga", factory: true, server: "local", folder, askFirst: true } as Parameters<typeof engine.createSession>[0]) as FactorySession;
	const cards: string[] = [];
	session.subscribe((event) => {
		if (event.type === "proposal" && event.state === "pending") {
			cards.push(event.command ?? "");
			const id = event.id, approve = event.label !== "Apply verified changes";
			void (approve && beforeApprove ? beforeApprove() : Promise.resolve()).then(() => session.resolve(id, approve));
		}
	});
	const turn = async (text: string, request: string) => {
		const idle = new Promise<void>((resolve) => { const off = session.subscribe((e) => { if (e.type === "status" && e.state === "idle") { off(); resolve(); } }); });
		session.send(text, request);
		await idle;
	};
	const saved = async () => {
		const runs = await readdir(path.join(root, "runs", "workflow-runs")).catch(() => []);
		return runs.length ? (JSON.parse(await readFile(path.join(root, "runs", "workflow-runs", runs[0]!, "run.json"), "utf8")) as { workflow: Workflow }).workflow : undefined;
	};
	return { turn, cards, saved };
}
const taskOf = (wf: Workflow | undefined, id: string) => String((wf?.steps.find((s) => s.id === id) as { task?: string } | undefined)?.task ?? "");
const count = (text: string, part: string) => text.split(part).length - 1;

describe.each([
	["English", "The FIFO in stream_top holds only 15 words instead of 16. Fix it and run synthesis only.", "Change the child, stream_top.u_fifo."],
	["Japanese", "stream_top の FIFO が 16 ワードではなく 15 ワードしか保持しません。修正して、合成のみ実行してください。", "u_fifo の sync_fifo を修正してください。"],
])("K3 findings through the child question (%s)", (_locale, request, answer) => {
	it("the repair worker's task carries the reviewed findings once after the child choice; the bench writer never sees them", async () => {
		const f = await openHanded([call(request), "Which one?", call(request, "stream_top.u_fifo"), "Done."]);
		await f.turn(await handoffOf(request), request);
		await f.turn(answer, answer);
		expect(f.cards).toHaveLength(1);
		expect(f.cards[0]).toMatch(/^Context: findings from "FPGA Agent: FIFO investigation" go to the repair worker only/m);
		expect(f.cards[0]).toContain("May change: hw/rtl/sync_fifo.sv");
		expect(f.cards[0]).toContain("stream_top stays the build top");
		const wf = await f.saved();
		expect(count(taskOf(wf, "implement"), "FINDING-k3")).toBe(1);
		for (const step of wf!.steps.filter((s) => s.id !== "implement")) expect(JSON.stringify(step)).not.toContain("FINDING-k3");
	}, 180000);
	it("withholds the findings when the file changed between the question and the answer", async () => {
		const f = await openHanded([call(request), "Which one?", call(request, "stream_top.u_fifo"), "Done."]);
		await f.turn(await handoffOf(request), request);
		const rtl = path.join(folder, "hw/rtl/sync_fifo.sv");
		await writeFile(rtl, (await readFile(rtl, "utf8")) + "\n// edited meanwhile\n");
		await f.turn(answer, answer);
		expect(f.cards[0]).toMatch(/^Context: earlier findings not used: hw\/rtl\/sync_fifo\.sv changed since the investigation/m);
		expect(JSON.stringify(await f.saved())).not.toContain("FINDING-k3");
	}, 180000);
	it("withholds the findings when the file changes after the plan card and before dispatch", async () => {
		const rtl = path.join(folder, "hw/rtl/sync_fifo.sv");
		const f = await openHanded([call(request), "Which one?", call(request, "stream_top.u_fifo"), "Done."], async () => { await writeFile(rtl, (await readFile(rtl, "utf8")) + "\n// edited after preview\n"); });
		await f.turn(await handoffOf(request), request);
		await f.turn(answer, answer);
		expect(f.cards[0]).toMatch(/^Context: findings from "FPGA Agent: FIFO investigation" go to the repair worker only/m);
		expect(JSON.stringify(await f.saved() ?? {})).not.toContain("FINDING-k3");
	}, 180000);
	it("project then child: the findings survive both questions and reach only the repair worker once", async () => {
		const xpr = "hw/vivado/demo_prj/demo_prj.xpr";
		await mkdir(path.join(folder, "alt", "b"), { recursive: true });
		await writeFile(path.join(folder, "alt", "b", "b.xpr"), "<Project/>");
		const withProject = `@tool run_workflow\ntask: ${request}\nproject: ${xpr}\n@end`;
		const f = await openHanded([call(request), "Which project?", withProject, "Which one?", "Done."]);
		await f.turn(await handoffOf(request), request);
		const useProject = request.startsWith("The") ? `Use ${xpr}.` : `${xpr} を使ってください。`;
		await f.turn(useProject, useProject);
		expect(f.cards).toHaveLength(0);
		await f.turn(answer, answer);
		expect(f.cards).toHaveLength(1);
		expect(f.cards[0]).toContain(`Vivado project: ${xpr}`);
		expect(f.cards[0]).toMatch(/^Context: findings from "FPGA Agent: FIFO investigation" go to the repair worker only/m);
		const wf = await f.saved();
		expect(count(taskOf(wf, "implement"), "FINDING-k3")).toBe(1);
		for (const step of wf!.steps.filter((s) => s.id !== "implement")) expect(JSON.stringify(step)).not.toContain("FINDING-k3");
	}, 180000);
	it("an unrelated new request does not inherit the findings", async () => {
		const other = request.startsWith("The") ? "Change the FIFO depth in hw/rtl/sync_fifo.sv to 32 and verify." : "hw/rtl/sync_fifo.sv の FIFO の深さを 32 に変更して検証してください。";
		const f = await openHanded([call(request), "Which one?", call(other), "Done."]);
		await f.turn(await handoffOf(request), request);
		await f.turn(other, other);
		expect(JSON.stringify(await f.saved() ?? {})).not.toContain("FINDING-k3");
		for (const card of f.cards) expect(card).not.toMatch(/findings from/);
	}, 180000);
});
