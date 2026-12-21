// Project overview turns ("can you understand the project"): the harness maps the repository before the first model
// call, keeps the turn read-only, and ends a read loop with a bounded summary instead of a tool-limit stop.
// Real createSession with a scripted model, EN and JA. Assertions check behavior, not exact harness wording.
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSession } from "../src/session.ts";

const FILES: Record<string, string> = {
	"README.md": "# uart_stream\n\nA UART transmitter fed by a small FIFO. Top level is hw/rtl/top.sv.\n",
	"hw/rtl/top.sv": "module top (input logic clk, input logic rst_n, input logic [7:0] data, input logic valid, output logic tx);\n\tlogic [7:0] q;\n\tlogic empty;\n\tfifo u_fifo (.clk, .rst_n, .din(data), .wr(valid), .dout(q), .empty);\n\tuart_tx u_tx (.clk, .rst_n, .data(q), .start(!empty), .tx);\nendmodule\n",
	"hw/rtl/uart_tx.sv": "module uart_tx #(parameter CLKS_PER_BIT = 868) (input logic clk, input logic rst_n, input logic [7:0] data, input logic start, output logic tx);\n\tlogic [9:0] shift;\n\talways_ff @(posedge clk) if (!rst_n) tx <= 1'b1;\nendmodule\n",
	"hw/rtl/fifo.sv": "module fifo #(parameter DEPTH = 16) (input logic clk, input logic rst_n, input logic [7:0] din, input logic wr, output logic [7:0] dout, output logic empty);\nendmodule\n",
	"hw/tb/tb_top.sv": "module tb_top;\n\tinitial $finish;\nendmodule\n",
};
// Extra unique files for the control: one distinct file per read.
const UNIQUE = Array.from({ length: 40 }, (_, i) => `hw/rtl/blk${i + 1}.sv`);
const GENERATED = Array.from({ length: 6 }, (_, i) => `hw/vivado/demo/demo.gen/ipshared/auto${i}.sv`);
for (const [i, rel] of GENERATED.entries()) FILES[rel] = `module auto${i}; endmodule\n`;
FILES["hw/vivado/demo/demo.xpr"] = '<Project Name="demo"/>';
FILES["hw/vivado/demo/demo.srcs/sources_1/bd/system.bd"] = '{"design":{"name":"system"}}';
FILES["hw/constraints/board.xdc"] = "create_clock -period 6.25 [get_ports clk]";
for (const [i, rel] of UNIQUE.entries()) FILES[rel] = `module blk${i + 1} (input logic clk);\nendmodule\n`;

const read = (rel: string) => `@tool read_file\npath: ${rel}\n@end`;
const READ_A = read("hw/rtl/top.sv");
const READ_B = read("hw/rtl/uart_tx.sv");
const WRITE = "@tool write_file\npath: hw/rtl/top.sv\n---\nmodule top; endmodule\n@end";

const REQUESTS = { en: "can you understand the project", ja: "このプロジェクトの全体像を説明してください" } as const;
const SUMMARY = {
	en: "The project is a UART transmitter: hw/rtl/top.sv connects hw/rtl/fifo.sv to hw/rtl/uart_tx.sv.",
	ja: "このプロジェクトは UART 送信機です。hw/rtl/top.sv が hw/rtl/fifo.sv と hw/rtl/uart_tx.sv を接続します。",
} as const;
const UNKNOWN = { en: /unknown|not (?:yet )?(?:read|checked|confirmed|known|verified)|unverified|unclear/i, ja: /不明|未確認|未読|読んでいない|確認していない|わかりません|分かりません/ } as const;
// A stop at the tool-call limit, in either locale.
const LIMIT_STOP = /Stopped after \d+ tool calls|tool[- ]call limit|ツール呼び出し.*(?:上限|停止)/;

type Request = { messages: { role: string; content: unknown }[]; tools?: { function: { name: string } }[] };
type Event = { type: string; [k: string]: unknown };
type Snapshot = { system: string; all: string; offersRead: boolean; offersAnyTool: boolean; executed: number; repoMapDone: boolean };

let root: string;
beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), "project-overview-")); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

/** Final state of each tool step, by id. */
const steps = (events: Event[], from = 0) => {
	const byId = new Map<string, Event>();
	for (const e of events.slice(from)) if (e.type === "step") byId.set(String(e.id), e);
	return [...byId.values()];
};
const executedReads = (events: Event[], from = 0) => steps(events, from).filter((s) => s.tool === "read_file" && s.status === "ok");

/**
 * `reply` sees whether the request still offers read_file, so a scripted model can obey (or ignore) a summary request.
 */
async function start(language: "en" | "ja", reply: (offersRead: boolean, index: number) => string, maxTurns = 20) {
	const workspace = path.join(root, "work");
	for (const [rel, text] of Object.entries(FILES)) {
		await mkdir(path.dirname(path.join(workspace, rel)), { recursive: true });
		await writeFile(path.join(workspace, rel), text);
	}
	const agentDir = path.join(root, "agents", "fpga");
	await mkdir(agentDir, { recursive: true });
	await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "FPGA", tools: ["repo_map", "read_file", "search_code", "write_file"], smallFileLines: 0, maxTurns }));
	await writeFile(path.join(agentDir, "prompt.md"), "FPGA.\n");
	const events: Event[] = [];
	const requests: Request[] = [];
	const snapshots: Snapshot[] = [];
	let script = reply;
	const fetchFn = (async (_u: unknown, init?: { body?: unknown }) => {
		const request = JSON.parse(String(init?.body)) as Request;
		requests.push(request);
		const system = String(request.messages[0]?.content ?? "");
		const names = (request.tools ?? []).map((t) => t.function.name);
		const offersRead = system.includes("- read_file: ") || names.includes("read_file");
		const offersAnyTool = names.length > 0 || /^- (?:read_file|repo_map|search_code|write_file): /m.test(system);
		const done = steps(events).filter((s) => s.status !== "running");
		snapshots.push({
			system, all: JSON.stringify(request.messages), offersRead, offersAnyTool,
			executed: done.filter((s) => s.status === "ok").length,
			repoMapDone: done.some((s) => s.tool === "repo_map" && s.status === "ok"),
		});
		const content = script(offersRead, requests.length - 1);
		return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }] }), { status: 200, headers: { "content-type": "application/json" } });
	}) as unknown as typeof fetch;
	const session = await createSession({
		id: "overview", agentDir, workspace, server: { baseUrl: "http://fake/v1", model: "fake" },
		commands: { compile: [], simulate: [] }, runsDir: path.join(root, "runs"), askFirst: true, verifyAfterEdit: false, fetchFn,
		...(language === "ja" ? { responseLanguage: "ja" as const } : {}),
		exec: async () => ({ code: 0, stdout: "", stderr: "", timedOut: false, notFound: false }),
		runWorkflow: async () => ({ ok: true, text: "ran" }),
	});
	session.subscribe((e) => {
		events.push(e as never);
		// Ask-first: approve every proposal, so a proposal that appears would also write.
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
	const hashes = async () => {
		const out: Record<string, string> = {};
		for (const rel of Object.keys(FILES)) out[rel] = createHash("sha256").update(await readFile(path.join(workspace, rel))).digest("hex");
		return out;
	};
	// Replace the scripted model for a later turn; the index then counts from that turn's first call.
	const rescript = (next: (offersRead: boolean, index: number) => string) => {
		const offset = requests.length;
		script = (offers, i) => next(offers, i - offset);
	};
	return { session, events, requests, snapshots, turn, hashes, rescript };
}

const lastAgent = (events: Event[]) => events.filter((e) => e.type === "agent").at(-1);
const proposals = (events: Event[]) => events.filter((e) => e.type === "proposal" && e.state === "pending");
const limitStopped = (events: Event[]) => events.some((e) => e.type === "note" && LIMIT_STOP.test(String(e.text ?? "")));

describe("project overview turns", () => {
	for (const lang of ["en", "ja"] as const) {
		const request = REQUESTS[lang];

		it(`[${lang}] "${request}": repo_map runs first as a real step and the model sees the map and a search_code hint`, async () => {
			const k = await start(lang, () => SUMMARY[lang]);
			await k.turn(request);
			// The map is a real, finished tool step before the first model call.
			expect(k.snapshots[0]?.repoMapDone).toBe(true);
			const first = steps(k.events)[0];
			expect(first?.tool).toBe("repo_map");
			expect(first?.status).toBe("ok");
			expect(String(first?.result ?? "")).toContain("uart_tx");
			// The first request carries the map and points the model at search_code beyond the tool list.
			expect(k.snapshots[0]?.all).toContain("uart_tx");
			expect(k.snapshots[0]?.system).toContain("- search_code: ");
			const plain = k.requests[0]!.messages.map((m) => typeof m.content === "string" ? m.content : JSON.stringify(m.content)).join("\n");
			expect(plain.replace(/^- search_code: .*$/gm, "")).toContain("search_code");
			// Read-only scope: inspection tools are offered, write_file is not.
			expect(k.snapshots[0]?.system).toContain("- read_file: ");
			expect(k.snapshots[0]?.system).not.toContain("- write_file: ");
		});

		it(`[${lang}] an attempted write is rejected with no approval or change`, async () => {
			const k = await start(lang, (_offers, i) => [WRITE, READ_A][i] ?? SUMMARY[lang]);
			const before = await k.hashes();
			await k.turn(request);
			expect(proposals(k.events)).toEqual([]);
			expect(steps(k.events).some((s) => s.tool === "write_file" && s.status === "ok")).toBe(false);
			expect(await k.hashes()).toEqual(before);
			expect(lastAgent(k.events)?.text).toBe(SUMMARY[lang]);
		});

		it(`[${lang}] a normal early answer passes through unchanged with no forced summary`, async () => {
			const k = await start(lang, (_offers, i) => [READ_A][i] ?? SUMMARY[lang]);
			const before = await k.hashes();
			await k.turn(request);
			expect(k.requests.length).toBe(2);
			expect(k.snapshots.every((s) => s.offersRead)).toBe(true);
			expect(lastAgent(k.events)?.text).toBe(SUMMARY[lang]);
			expect(limitStopped(k.events)).toBe(false);
			expect(await k.hashes()).toEqual(before);
		});

		const LOOP = [WRITE, READ_A, READ_B, READ_A, READ_B, READ_A, READ_B, READ_A, READ_B];

		it(`[${lang}] varying the requested end line cannot hide identical returned ranges`, async () => {
			const k = await start(lang, (offers, i) => offers
				? (i % 2 ? READ_B : READ_A).replace("@end", `to: ${200 + i}\n@end`) : SUMMARY[lang]);
			await k.turn(request);
			expect(k.requests.length).toBeLessThan(10);
			expect(k.snapshots.at(-1)?.offersAnyTool).toBe(false);
			expect(lastAgent(k.events)?.text).toBe(SUMMARY[lang]);
			expect(limitStopped(k.events)).toBe(false);
		});

		it(`[${lang}] an explicit no-edit overview still gets the project map`, async () => {
			const k = await start(lang, () => SUMMARY[lang]);
			await k.turn(lang === "ja" ? "このプロジェクトを編集せずに概要を教えて" : "Give me a project overview without editing");
			expect(k.snapshots[0]?.repoMapDone).toBe(true);
		});

		it(`[${lang}] a request without tools skips even the automatic map`, async () => {
			const k = await start(lang, () => lang === "ja" ? "情報が不足しています。" : "I need more context.");
			await k.turn(lang === "ja" ? "ツールを使わずにこのプロジェクトの概要を教えて" : "Explain this project without using tools");
			expect(k.snapshots[0]?.repoMapDone).toBe(false);
			expect(k.snapshots[0]?.offersAnyTool).toBe(false);
		});

		it(`[${lang}] interleaved re-reads of unchanged files end in a no-tool summary request that the model obeys`, async () => {
			const k = await start(lang, (offers, i) => !offers ? SUMMARY[lang] : LOOP[i] ?? READ_A);
			const before = await k.hashes();
			await k.turn(request);
			expect(k.requests.length).toBeLessThan(12);
			// The harness asked for a summary with no tools offered, after the loop had started.
			const ask = k.snapshots.findIndex((s) => !s.offersRead && !s.offersAnyTool);
			expect(ask).toBeGreaterThan(1);
			expect(executedReads(k.events).length).toBeLessThanOrEqual(8);
			expect(lastAgent(k.events)?.text).toBe(SUMMARY[lang]);
			expect(limitStopped(k.events)).toBe(false);
			expect(proposals(k.events)).toEqual([]);
			expect(await k.hashes()).toEqual(before);
		});

		it(`[${lang}] if the model keeps calling tools, the harness gives a bounded partial summary with evidence and unknowns`, async () => {
			const k = await start(lang, (_offers, i) => LOOP[i] ?? READ_A);
			const before = await k.hashes();
			await k.turn(request);
			expect(k.requests.length).toBeLessThan(12);
			expect(k.snapshots.some((s) => !s.offersRead && !s.offersAnyTool)).toBe(true);
			// Reads requested after the summary request are not executed.
			expect(executedReads(k.events).length).toBeLessThanOrEqual(8);
			expect(limitStopped(k.events)).toBe(false);
			const text = String(lastAgent(k.events)?.text ?? "");
			expect(text).not.toContain("@tool");
			expect(text).toContain("hw/rtl/top.sv");
			expect(text).toContain("hw/rtl/uart_tx.sv");
			expect(text).toMatch(UNKNOWN[lang]);
			expect(text.length).toBeLessThan(4000);
			expect(proposals(k.events)).toEqual([]);
			expect(await k.hashes()).toEqual(before);

			// A new turn starts fresh: the same file can be read again.
			const follow = lang === "en" ? "explain hw/rtl/top.sv" : "hw/rtl/top.sv を説明してください";
			const mark = k.events.length;
			k.rescript((_offers, i) => [READ_A][i] ?? SUMMARY[lang]);
			await k.turn(follow);
			const reread = executedReads(k.events, mark).filter((s) => String(s.target).includes("top.sv"));
			expect(reread.length).toBe(1);
			expect(String(reread[0]?.result ?? "")).toContain("module top");
			expect(lastAgent(k.events)?.text).toBe(SUMMARY[lang]);
			expect(limitStopped(k.events)).toBe(false);
		});

		it(`[${lang}] a nested project reaches late constraints and gets a mandatory summary below the profile ceiling`, async () => {
			const paths = ["hw/vivado/demo/demo.xpr", "hw/vivado/demo/demo.srcs/sources_1/bd/system.bd",
				...UNIQUE.slice(0, 16), "hw/constraints/board.xdc", ...UNIQUE.slice(16)];
			const answer = lang === "ja" ? "hw/constraints/board.xdc で周期は 6.25 ns です。" : "hw/constraints/board.xdc sets a 6.25 ns period.";
			const k = await start(lang, (offers, i) => offers ? read(paths[i]!) : answer, 22);
			const before = await k.hashes();
			await k.turn(request);
			const final = k.snapshots.at(-1)!;
			expect(final.executed).toBe(21);
			expect(final.all).toContain("create_clock -period 6.25");
			expect(k.snapshots.filter(s => !s.offersAnyTool)).toHaveLength(1);
			expect(lastAgent(k.events)?.text).toBe(answer);
			expect(limitStopped(k.events)).toBe(false);
			expect(await k.hashes()).toEqual(before);
		});

		it(`[${lang}] the default profile finishes a productive exploration with a tool-free answer`, async () => {
			const k = await start(lang, (offers, i) => offers ? read(UNIQUE[i]!) : SUMMARY[lang], 40);
			await k.turn(request);
			expect(k.snapshots.at(-1)?.executed).toBe(39);
			expect(k.snapshots.at(-1)?.offersAnyTool).toBe(false);
			expect(limitStopped(k.events)).toBe(false);
			expect(lastAgent(k.events)?.text).toBe(SUMMARY[lang]);
		});

		it(`[${lang}] a generated-only extension ends in a partial answer if the model insists on more tools`, async () => {
			const paths = [...UNIQUE.slice(0, 11), ...GENERATED, ...UNIQUE.slice(11)];
			const k = await start(lang, (_, i) => read(paths[i]!), 40);
			await k.turn(request);
			expect(k.snapshots.at(-1)?.executed).toBe(18);
			expect(k.snapshots.at(-1)?.offersAnyTool).toBe(false);
			expect(executedReads(k.events)).toHaveLength(17);
			expect(lastAgent(k.events)?.text).toMatch(UNKNOWN[lang]);
			expect(limitStopped(k.events)).toBe(false);
		});

		it(`[${lang}] control: unique reads with maxTurns 6 get a summary request before the limit, and the model obeys`, async () => {
			const k = await start(lang, (offers, i) => !offers ? SUMMARY[lang] : UNIQUE[i] ? read(UNIQUE[i]!) : SUMMARY[lang], 6);
			const before = await k.hashes();
			await k.turn(request);
			const ask = k.snapshots.find((s) => !s.offersRead && !s.offersAnyTool);
			expect(ask).toBeDefined();
			expect(ask!.executed).toBeLessThan(6);
			expect(executedReads(k.events).length).toBeLessThan(6);
			expect(steps(k.events).some((s) => s.status === "blocked")).toBe(false);
			expect(limitStopped(k.events)).toBe(false);
			expect(lastAgent(k.events)?.text).toBe(SUMMARY[lang]);
			expect(await k.hashes()).toEqual(before);
		});
	}
});
