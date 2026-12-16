import { expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import * as checkpoints from "../src/checkpoints.ts";
import { createSession } from "../src/session.ts";

const content = (n: number) => `module a; localparam VALUE=${n}; endmodule // state${n}\n`;
const cases = ["edit", "finalization"].flatMap(gate => [1, 2, 3].map(target => ({ gate, target })));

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
		exec: async () => ({ code: 0, stdout: "PASS\n", stderr: "", timedOut: false, notFound: false }),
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
		else expect(verified).toHaveLength(target - 1);
		for (const e of verified) if (e.type === "walkthrough") {
			expect(e.evidence?.checkpoint).toBe(`turn ${e.turn}`);
			expect(e.verification).toBe("incomplete"); // A compile alone does not prove RTL behavior.
		}
		expect(saved.events.some(e => e.type === "proposal" && e.state === "pending")).toBe(false);
		for (const e of saved.events.filter(e => e.type === "step" || e.type === "walkthrough")) expect(e.turn).toBeLessThan(target);
	} finally { release(); session.close(); spy?.mockRestore(); await rm(root, { recursive: true, force: true }); }
}, 10000);
