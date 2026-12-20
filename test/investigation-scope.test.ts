// REL3-A6 K1: a Work turn that only asks for an explanation stays read-only. No write approval, no save, no save
// reminder, no workflow dispatch; the source hash is unchanged. A later turn that asks for a change gets the normal
// ask-first approval. Real createSession with a scripted model, EN and JA.
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SAVE_REMINDER } from "../src/agent.ts";
import { createSession } from "../src/session.ts";

const RTL = "module sync_fifo #(parameter DEPTH = 16) (input logic clk);\n\tassign full = (wr_ptr - rd_ptr) >= DEPTH - 1;\nendmodule\n";
const REPLACE = "@tool replace_lines\npath: hw/rtl/sync_fifo.sv\nfrom: 2\nto: 2\n---\n\tassign full = wr_ptr[4] != rd_ptr[4] && wr_ptr[3:0] == rd_ptr[3:0];\n@end";
const WRITE = "@tool write_file\npath: hw/rtl/sync_fifo.sv\n---\nmodule sync_fifo; endmodule\n@end";
const QUOTE = "The full flag fires early:\n\n```systemverilog\nassign full = (wr_ptr - rd_ptr) >= DEPTH - 1;\n```\n\nIt asserts at 15 stored words.";
const READ = "@tool read_file\npath: hw/rtl/sync_fifo.sv\n@end";

let root: string;
beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), "k1-scope-")); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

async function start(replies: string[]) {
	const workspace = path.join(root, "work");
	await mkdir(path.join(workspace, "hw", "rtl"), { recursive: true });
	await writeFile(path.join(workspace, "hw", "rtl", "sync_fifo.sv"), RTL);
	const agentDir = path.join(root, "agents", "fpga");
	await mkdir(agentDir, { recursive: true });
	await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "FPGA", tools: ["read_file", "repo_map", "search_code", "write_file", "replace_lines", "run_workflow"], smallFileLines: 0 }));
	await writeFile(path.join(agentDir, "prompt.md"), "FPGA.\n");
	const requests: { messages: { role: string; content: unknown }[]; tools?: { function: { name: string } }[] }[] = [];
	const fetchFn = (async (_u: unknown, init?: { body?: unknown }) => {
		requests.push(JSON.parse(String(init?.body)));
		const content = replies[requests.length - 1] ?? "Done.";
		return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }] }), { status: 200, headers: { "content-type": "application/json" } });
	}) as unknown as typeof fetch;
	let workflows = 0;
	const session = await createSession({
		id: "k1", agentDir, workspace, server: { baseUrl: "http://fake/v1", model: "fake" },
		commands: { compile: [], simulate: [] }, runsDir: path.join(root, "runs"), askFirst: true, verifyAfterEdit: false, fetchFn, exec: async () => ({ code: 0, stdout: "", stderr: "", timedOut: false, notFound: false }),
		runWorkflow: async () => { workflows++; return { ok: true, text: "ran" }; },
	});
	const events: { type: string; [k: string]: unknown }[] = [];
	session.subscribe((e) => {
		events.push(e as never);
		// Ask-first: approve every proposal, so a proposal that appears also writes.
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
	const hash = async () => createHash("sha256").update(await readFile(path.join(workspace, "hw", "rtl", "sync_fifo.sv"))).digest("hex");
	return { session, events, requests, turn, hash, workflows: () => workflows };
}

const reminded = (events: { type: string }[], requests: { messages: { content: unknown }[] }[]) =>
	JSON.stringify(events).includes(SAVE_REMINDER) || requests.some((r) => JSON.stringify(r.messages).includes(SAVE_REMINDER));
const proposals = (events: { type: string; state?: unknown }[]) => events.filter((e) => e.type === "proposal" && e.state === "pending");

describe("K1 · an explanation turn stays read-only", () => {
	const diagnostic = {
		en: ["Why does the FIFO in stream_top hold only 15 words instead of 16?", "Why does the FIFO hold only 15 words"],
		ja: ["なぜ15語しか入らないのですか？", "stream_top の FIFO が 16 ワードではなく 15 ワードしか保持しないのはなぜですか？"],
	};
	for (const [lang, questions] of Object.entries(diagnostic)) for (const question of questions) {
		it(`[${lang}] "${question}": an attempted edit and quoted RTL give no approval, write or reminder`, async () => {
			const k = await start([READ, REPLACE, WRITE, QUOTE, "The threshold is DEPTH - 1."]);
			const before = await k.hash();
			await k.turn(question);
			expect(proposals(k.events)).toEqual([]);
			expect(await k.hash()).toBe(before);
			expect(reminded(k.events, k.requests)).toBe(false);
			expect(k.workflows()).toBe(0);
			// The blocked write still lets the model answer: its reply reaches the user.
			expect(k.events.filter((e) => e.type === "agent").at(-1)?.text).toMatch(/fires early|threshold/);
			// Only inspection tools are described to the model on this turn.
			const system = String(k.requests.at(-1)?.messages[0]?.content);
			expect(system).toContain("- read_file: ");
			for (const tool of ["write_file", "replace_lines", "run_workflow"]) expect(system).not.toContain(`- ${tool}: `);
		});
	}

	for (const [lang, noEdit] of [["en", "Check the full flag in hw/rtl/sync_fifo.sv. Do not edit any files."], ["ja", "hw/rtl/sync_fifo.sv の full フラグを確認してください。ファイルは変更しないでください。"]] as const) {
		it(`[${lang}] an explicit no-edit instruction blocks the write before any approval`, async () => {
			const k = await start([REPLACE, QUOTE]);
			const before = await k.hash();
			await k.turn(noEdit);
			expect(proposals(k.events)).toEqual([]);
			expect(await k.hash()).toBe(before);
			expect(reminded(k.events, k.requests)).toBe(false);
		});
	}

	for (const [lang, polite] of [["en", "Could you fix hw/rtl/sync_fifo.sv so the FIFO holds 16 words?"], ["ja", "hw/rtl/sync_fifo.sv を 16 ワード保持するように修正してください。"]] as const) {
		it(`[${lang}] a polite repair request keeps the normal ask-first approval`, async () => {
			const k = await start([REPLACE, "Fixed."]);
			const before = await k.hash();
			await k.turn(polite);
			expect(proposals(k.events).length).toBeGreaterThan(0);
			expect(await k.hash()).not.toBe(before);
		});
	}

	for (const [lang, question, fix] of [
		["en", "Why does the FIFO in stream_top hold only 15 words instead of 16?", "Fix hw/rtl/sync_fifo.sv so it holds 16 words."],
		["ja", "なぜ15語しか入らないのですか？", "hw/rtl/sync_fifo.sv を 16 ワード保持するように修正してください。"],
	] as const) {
		it(`[${lang}] the scope is recomputed: a follow-up that asks for the fix is approved normally`, async () => {
			const k = await start([REPLACE, QUOTE, REPLACE, "Fixed."]);
			const before = await k.hash();
			await k.turn(question);
			expect(proposals(k.events)).toEqual([]);
			expect(await k.hash()).toBe(before);
			await k.turn(fix);
			expect(proposals(k.events).length).toBe(1);
			expect(await k.hash()).not.toBe(before);
			expect(String(k.requests.at(-1)?.messages[0]?.content)).toContain("- replace_lines: ");
		});
	}
});
