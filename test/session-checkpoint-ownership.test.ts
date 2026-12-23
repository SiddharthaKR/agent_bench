import { expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import * as checkpoints from "../src/checkpoints.ts";
import { createSession } from "../src/session.ts";

const content = (n: number) => `module a; localparam VALUE=${n}; endmodule // state${n}\n`;
const cases = ["edit", "execution", "finalization"].flatMap(gate => [1, 2, 3].map(target => ({ gate, target })));

it.each(cases)("owns edits and restores files/history/evidence before turn $target ($gate queue)", async ({ gate: gateAt, target }) => {
	const root = await mkdtemp(path.join(os.tmpdir(), "checkpoint-owner-"));
	const agentDir = path.join(root, "agent"); await mkdir(agentDir);
	await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "fixture", tools: ["write_file", "compile"] }));
	await writeFile(path.join(agentDir, "prompt.md"), "Apply the requested edit and compile it.");
	await writeFile(path.join(root, "a.v"), content(0));
	let entered!: () => void, release!: () => void;
	const began = new Promise<void>(r => { entered = r; });
	const blocked = new Promise<void>(r => { release = r; });
	const original = checkpoints.finalizeTurnCheckpoint;
	const spy = gateAt === "finalization" ? vi.spyOn(checkpoints, "finalizeTurnCheckpoint").mockImplementationOnce(async (...args) => { entered(); await blocked; return original(...args); }) : undefined;
	const stages = new Map<number, number>();
	const session = await createSession({ id: "owner", agentDir, workspace: root, runsDir: path.join(root, "runs"), server: { baseUrl: "http://fake", model: "fixture" }, commands: { compile: ["mock-compiler", "{files}"], simulate: [] }, askFirst: gateAt === "edit",
		exec: async () => { if (gateAt === "execution" && !stages.has(2)) { entered(); await blocked; } return { code: 0, stdout: "PASS\n", stderr: "", timedOut: false, notFound: false }; },
		fetchFn: async (_url, init) => {
			const messages = JSON.parse(String(init?.body)).messages as { role: string; content: string }[];
			const matches = messages.filter(m => m.role === "user").flatMap(m => [...m.content.matchAll(/\brequest-([123])\b/g)]);
			const n = Number(matches.at(-1)?.[1]);
			if (!n) throw new Error("Missing fixture request");
			const stage = stages.get(n) ?? 0; stages.set(n, stage + 1);
			const reply = stage === 0 ? `@tool write_file\npath: a.v\n---\n${content(n)}@end` : stage === 1 ? "@tool compile\nfiles: a.v\n@end" : `Done ${n}.`;
			return Response.json({ choices: [{ message: { content: reply }, finish_reason: "stop" }] });
		} });
	let firstProposal: string | undefined;
	let autoApprove = false;
	session.subscribe(e => {
		if (e.type === "proposal" && e.state === "pending") {
			if (!autoApprove) { firstProposal = e.id; entered(); }
			else session.resolve(e.id, true);
		}
	});
	try {
		session.send("request-1"); await began;
		const done = new Promise<void>(resolve => session.subscribe(e => { if (e.type === "status" && e.state === "idle") resolve(); }));
		session.send("request-2"); session.send("request-3");
		autoApprove = true;
		if (firstProposal) session.resolve(firstProposal, true);
		release(); await done;
		expect(await readFile(path.join(root, "a.v"), "utf8")).toBe(content(3));
		const cpDir = checkpoints.checkpointsDir(path.join(root, "runs"), "owner");
		for (const n of [1, 2, 3]) {
			const cp = await checkpoints.readCheckpoint(cpDir, n);
			expect(cp?.files.map(f => f.path)).toEqual(["a.v"]);
			expect(await readFile(path.join(cpDir, String(n), cp!.files[0]!.backup!), "utf8")).toBe(content(n - 1));
			expect(cp!.files[0]!.afterHash).toBeTruthy();
		}
		const cards = session.events.filter(e => e.type === "walkthrough");
		for (const n of [1, 2, 3]) {
			const card = cards.find(e => e.turn === n);
			expect(card?.files.map(f => f.path)).toEqual(["a.v"]);
			const ownedChecks = session.events.filter(e => e.type === "step" && e.turn === n && e.tool === "compile" && e.status === "ok");
			expect(card?.checks).toHaveLength(ownedChecks.length);
			expect(card?.evidence?.checkpoint).toBe(`turn ${n}`);
			const proposal = session.events.find(e => e.type === "proposal" && e.turn === n && e.path === "a.v");
			if (proposal?.type === "proposal") expect(card?.files[0]?.added).toBe(proposal.diff.filter(l => l.kind === "add").length);
		}
		const restored = await session.restoreCheckpoint!(target, "both");
		expect(restored.skipped).toEqual([]);
		expect(await readFile(path.join(root, "a.v"), "utf8")).toBe(content(target - 1));
		const saved = session.snapshot();
		const users = saved.messages.filter(m => m.role === "user").map(m => m.content);
		expect(users).toEqual(Array.from({ length: target - 1 }, (_, n) => expect.anything()));
		const history = JSON.stringify(saved.messages);
		for (let n = target; n <= 3; n++) { expect(history).not.toContain(`request-${n}`); expect(history).not.toContain(`state${n}`); }
		for (let n = 1; n < target; n++) expect(history).toContain(`request-${n}`);
		expect(saved.events.filter(e => e.type === "user").map(e => e.text)).toEqual(Array.from({ length: target - 1 }, (_, n) => `request-${n + 1}`));
		const verified = saved.events.filter(e => e.type === "walkthrough" && e.checks.some(c => c.tool === "compile" && c.passed));
		if (gateAt === "edit") expect(verified).toHaveLength(0);
		else if (gateAt === "finalization") expect(verified).toHaveLength(target - 1);
		const reopened = await createSession({ id: "restart-owner", agentDir, workspace: root, runsDir: path.join(root, "runs"), server: { baseUrl: "http://fake", model: "fixture" }, commands: { compile: [], simulate: [] }, askFirst: false });
		try {
			reopened.restore(JSON.parse(JSON.stringify(saved)));
			expect(reopened.snapshot().messages).toEqual(saved.messages);
			expect(reopened.events.filter(e => e.type === "walkthrough")).toEqual(saved.events.filter(e => e.type === "walkthrough"));
		} finally { reopened.close(); }
		for (const e of verified) if (e.type === "walkthrough") {
			expect(e.evidence?.checkpoint).toBe(`turn ${e.turn}`);
			expect(e.verification).toBe("incomplete"); // A compile alone does not prove RTL behavior.
		}
		expect(saved.events.some(e => e.type === "proposal" && e.state === "pending")).toBe(false);
		for (const e of saved.events.filter(e => e.type === "step" || e.type === "walkthrough")) expect(e.turn).toBeLessThan(target);
	} finally { release(); await session.close(); spy?.mockRestore(); await rm(root, { recursive: true, force: true }); }
}, 10000);

it("keeps one ownership sequence across approval, execution and finalization arrivals", async () => {
	const root = await mkdtemp(path.join(os.tmpdir(), "checkpoint-mixed-"));
	const agentDir = path.join(root, "agent"); await mkdir(agentDir);
	await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "fixture", tools: ["write_file", "compile"] }));
	await writeFile(path.join(agentDir, "prompt.md"), "Edit then compile.");
	await writeFile(path.join(root, "a.v"), content(0));
	const stages = new Map<number, number>();
	let sentApproval = false, sentExecution = false, sentFinalization = false;
	const original = checkpoints.finalizeTurnCheckpoint;
	const spy = vi.spyOn(checkpoints, "finalizeTurnCheckpoint").mockImplementation(async (...args) => {
		if (args[1] === 3 && !sentFinalization) { sentFinalization = true; session.send("request-4"); }
		return original(...args);
	});
	const session = await createSession({ id: "mixed", agentDir, workspace: root, runsDir: path.join(root, "runs"), server: { baseUrl: "http://fake", model: "fixture" }, commands: { compile: ["mock-compiler", "{files}"], simulate: [] }, askFirst: true,
		exec: async (_program, _args, opts) => {
			// The design-file compile guard (b707b0d) compiles a.v in a tb-r4- temp folder before the write; this test
			// times arrivals on the agent's own compile call, so the guard's calls are answered without side effects.
			if (opts?.cwd?.includes("tb-r4-")) return { code: 0, stdout: "", stderr: "", timedOut: false, notFound: false };
			if (!sentExecution) { sentExecution = true; session.send("request-3"); }
			return { code: 0, stdout: "", stderr: "", timedOut: false, notFound: false };
		},
		fetchFn: async (_url, init) => {
			const messages = JSON.parse(String(init?.body)).messages as { role: string; content: string }[];
			const n = Number(messages.filter(m => m.role === "user").flatMap(m => [...m.content.matchAll(/request-([1-4])/g)]).at(-1)![1]);
			const stage = stages.get(n) ?? 0; stages.set(n, stage + 1);
			const reply = stage === 0 ? `@tool write_file\npath: a.v\n---\n${content(n)}@end` : stage === 1 ? "@tool compile\nfiles: a.v\n@end" : "Done.";
			return Response.json({ choices: [{ message: { content: reply }, finish_reason: "stop" }] });
		} });
	session.subscribe(e => {
		if (e.type === "proposal" && e.state === "pending") {
			if (!sentApproval) { sentApproval = true; session.send("request-2"); }
			session.resolve(e.id, true);
		}
	});
	try {
		const done = new Promise<void>(r => session.subscribe(e => { if (e.type === "status" && e.state === "idle") r(); }));
		session.send("request-1"); await done;
		expect([sentApproval, sentExecution, sentFinalization]).toEqual([true, true, true]);
		expect(await readFile(path.join(root, "a.v"), "utf8")).toBe(content(4));
		const cards = session.events.filter(e => e.type === "walkthrough");
		expect(cards.map(e => e.turn)).toEqual([1, 2, 3, 4]);
		for (const n of [1, 2, 3, 4]) {
			expect(cards[n - 1]?.evidence?.checkpoint).toBe(`turn ${n}`);
			expect(cards[n - 1]?.checks).toHaveLength(n === 1 ? 0 : 1);
			const cpDir = checkpoints.checkpointsDir(path.join(root, "runs"), "mixed");
			const cp = await checkpoints.readCheckpoint(cpDir, n);
			expect(await readFile(path.join(cpDir, String(n), cp!.files[0]!.backup!), "utf8")).toBe(content(n - 1));
		}
	} finally { session.close(); spy.mockRestore(); await rm(root, { recursive: true, force: true }); }
}, 10000);
