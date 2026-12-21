// REL3-A6 K1: a Work turn that only asks for an explanation stays read-only. No write approval, no save, no save
// reminder, no workflow dispatch; the source hash is unchanged. A later turn that asks for a change gets the normal
// ask-first approval. Real createSession with a scripted model, EN and JA.
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SAVE_REMINDER } from "../src/agent.ts";
import { handoffDraft } from "../web/src/work/factory-handoff.ts";
import { BENCH_EVIDENCE_REMINDER, createSession } from "../src/session.ts";

const RTL = "module sync_fifo #(parameter DEPTH = 16) (input logic clk);\n\tassign full = (wr_ptr - rd_ptr) >= DEPTH - 1;\nendmodule\n";
const REPLACE = "@tool replace_lines\npath: hw/rtl/sync_fifo.sv\nfrom: 2\nto: 2\n---\n\tassign full = wr_ptr[4] != rd_ptr[4] && wr_ptr[3:0] == rd_ptr[3:0];\n@end";
const WRITE = "@tool write_file\npath: hw/rtl/sync_fifo.sv\n---\nmodule sync_fifo; endmodule\n@end";
const QUOTE = "The full flag fires early:\n\n```systemverilog\nassign full = (wr_ptr - rd_ptr) >= DEPTH - 1;\n```\n\nIt asserts at 15 stored words.";
const READ = "@tool read_file\npath: hw/rtl/sync_fifo.sv\n@end";
const BENCH = "module tb_sync_fifo_scoreboard;\n\t// full must stay low until 16 words are stored\n\tinitial if (count < 16 && full) $error(\"full expected 0\");\nendmodule\n";
const READ_BENCH = "@tool read_file\npath: hw/tb/tb_sync_fifo_scoreboard.sv\n@end";

let root: string;
beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), "k1-scope-")); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

async function start(replies: string[], language?: "ja") {
	const workspace = path.join(root, "work");
	await mkdir(path.join(workspace, "hw", "rtl"), { recursive: true });
	await writeFile(path.join(workspace, "hw", "rtl", "sync_fifo.sv"), RTL);
	await mkdir(path.join(workspace, "hw", "tb"), { recursive: true });
	await writeFile(path.join(workspace, "hw", "tb", "tb_sync_fifo_scoreboard.sv"), BENCH);
	await mkdir(path.join(workspace, "tests"), { recursive: true });
	await writeFile(path.join(workspace, "tests", "README.md"), "Benches live in hw/tb.\n");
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
		commands: { compile: [], simulate: [] }, runsDir: path.join(root, "runs"), askFirst: true, verifyAfterEdit: false, fetchFn, ...(language ? { responseLanguage: language } : {}), exec: async () => ({ code: 0, stdout: "", stderr: "", timedOut: false, notFound: false }),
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

// REL3-A6 K2: a reply that says what a bench expects or shows needs that bench read (or a check run) in this turn.
// One bounded reminder asks for the targeted read; the unsupported answer is dropped from the history.
describe("K2 · claims about a bench need evidence from this turn", () => {
	const sent = (requests: { messages: { role: string; content: unknown }[] }[]) =>
		requests.filter((r) => { const last = r.messages.at(-1); return last?.role === "user" && String(last.content).includes(BENCH_EVIDENCE_REMINDER); }).length;
	const cases = [
		["en", "Why does the FIFO in stream_top hold only 15 words instead of 16?", "One slot stays unused by design; this matches the testbench expectations.", "The scoreboard in hw/tb/tb_sync_fifo_scoreboard.sv line 3 requires full to stay low below 16 words, so DEPTH - 1 at hw/rtl/sync_fifo.sv line 2 is early."],
		["ja", "なぜ15語しか入らないのですか？", "1 つの空きは意図的で、テストベンチの期待どおりです。", "hw/tb/tb_sync_fifo_scoreboard.sv の 3 行目は 16 語未満で full が 0 であることを要求するので、hw/rtl/sync_fifo.sv の 2 行目の DEPTH - 1 は早すぎます。"],
	] as const;
	for (const [lang, question, unsupported, grounded] of cases) {
		it(`[${lang}] an unread bench claim gets one targeted-read reminder; the grounded answer replaces it`, async () => {
			const k = await start([READ, unsupported, READ_BENCH, grounded]);
			await k.turn(question);
			expect(sent(k.requests)).toBe(1);
			expect(k.events.some((e) => e.type === "step" && e.tool === "read_file" && String(e.target).includes("tb_sync_fifo_scoreboard"))).toBe(true);
			expect(k.events.filter((e) => e.type === "agent").at(-1)?.text).toBe(grounded);
			// The rejected answer does not stay in the history that the model sees next.
			expect(JSON.stringify(k.requests.at(-1)?.messages)).not.toContain(unsupported);
		});
		it(`[${lang}] a bench claim after reading the bench passes without a reminder`, async () => {
			const k = await start([READ, READ_BENCH, grounded]);
			await k.turn(question);
			expect(sent(k.requests)).toBe(0);
		});
		it(`[${lang}] an answer that makes no bench claim gets no reminder`, async () => {
			const k = await start([READ, lang === "en" ? "The threshold DEPTH - 1 at line 2 asserts full at 15 words." : "2 行目の DEPTH - 1 により 15 語で full になります。"]);
			await k.turn(question);
			expect(sent(k.requests)).toBe(0);
		});
		it(`[${lang}] a repeated unsupported claim is withheld from the answer and the handoff, with no further model call`, async () => {
			const observed = lang === "en" ? "Line 2 of hw/rtl/sync_fifo.sv compares the difference with DEPTH - 1." : "hw/rtl/sync_fifo.sv の 2 行目は差を DEPTH - 1 と比較します。";
			const k = await start([READ, unsupported, `${observed} ${unsupported}`, "extra"], lang === "ja" ? "ja" : undefined);
			await k.turn(question);
			expect(sent(k.requests)).toBe(1);
			expect(k.requests.length).toBe(3);
			const reply = k.events.filter((e) => e.type === "agent").at(-1)!;
			expect(reply.text).not.toContain(unsupported);
			expect(reply.text).toContain(observed);
			expect(reply.text).toMatch(lang === "en" ? /Not confirmed: .*withheld/ : /未確認: .*表示していません/);
			const items = k.session.events.filter((e) => typeof (e as { id?: unknown }).id === "string");
			const draft = handoffDraft(items as never, String(reply.id));
			expect(draft?.findings ?? "").not.toContain(unsupported);
		});
		it(`[${lang}] a notes file, a failed read or a map hit is not bench evidence`, async () => {
			for (const lead of ["@tool read_file\npath: tests/README.md\n@end", "@tool read_file\npath: hw/tb/tb_missing.sv\n@end", "@tool repo_map\n@end"]) {
				const k = await start([READ, lead, unsupported, READ_BENCH, grounded]);
				await k.turn(question);
				expect(sent(k.requests)).toBe(1);
			}
		});
		it(`[${lang}] saying the bench was not read is honest, not a claim`, async () => {
			const honest = lang === "en" ? "I haven't read the testbench, so what it expects is unknown." : "テストベンチは読んでいないので、その期待は不明です。";
			const k = await start([READ, honest]);
			await k.turn(question);
			expect(sent(k.requests)).toBe(0);
			expect(k.events.filter((e) => e.type === "agent").at(-1)?.text).toBe(honest);
		});
		it(`[${lang}] an assertion after an uncertain clause is still checked, and withheld from the reply and the handoff`, async () => {
			const mixed = lang === "en" ? "I haven't read the testbench, but it expects 15 words." : "テストベンチは読んでいませんが、15 語を期待しています。";
			const k = await start([READ, mixed, mixed, "extra"], lang === "ja" ? "ja" : undefined);
			await k.turn(question);
			expect(sent(k.requests)).toBe(1);
			expect(k.requests.length).toBe(3);
			const reply = k.events.filter((e) => e.type === "agent").at(-1)!;
			expect(reply.text).not.toContain(mixed);
			const items = k.session.events.filter((e) => typeof (e as { id?: unknown }).id === "string");
			expect(handoffDraft(items as never, String(reply.id))?.findings ?? "").not.toContain(mixed);
		});
		it(`[${lang}] a read cannot show that a bench passes: an outcome claim needs a run`, async () => {
			const passes = lang === "en" ? "The scoreboard passes with this design." : "このデザインでスコアボードは合格します。";
			const k = await start([READ, READ_BENCH, passes, passes]);
			await k.turn(question);
			expect(sent(k.requests)).toBe(1);
			expect(k.events.filter((e) => e.type === "agent").at(-1)?.text).not.toContain(passes);
		});
	}
});
