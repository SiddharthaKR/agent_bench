// SE5: honest status and no unasked builds. Synthetic requests and files with other names than any user design.
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { asksForBuild, asksForChange, isBuildCommand, missingRequestedChange } from "../src/completion.ts";
import { protectedRefusal } from "../src/tools/edit_policy.ts";
import { createSession } from "../src/session.ts";
import type { Session } from "../src/shared/engine.ts";
import type { SessionEvent } from "../src/shared/api.ts";
import { realExec } from "../src/tools/exec.ts";

describe("SE5 a change asked as a question or a wish", () => {
	it.each([
		"can you add a FIFO between the two cores?",
		"Could you widen the counter to 12 bits?",
		"Would you please insert a register stage after the multiplier?",
		"I want the LED to blink at 2 Hz",
		"I want to add a second UART",
		"I would like a debug core on the SPI lines.",
	])("%s is a change", (request) => expect(asksForChange(request)).toBe(true));
	it.each([
		"can you explain how to add a debug core?",
		"Could you tell me what drives the reset?",
		"I want to understand the clocking.",
		"I would like to know why timing fails.",
		"What is the FIFO depth?",
	])("%s is not", (request) => expect(asksForChange(request)).toBe(false));
});

describe("SE5 scratch files are not the change", () => {
	it("a new testbench or a helper script alone does not deliver a change that did not ask for one", () => {
		expect(missingRequestedChange("modify", ["sim/tb_uart.sv"], "Add a parity bit to the UART.")).toBe(true);
		expect(missingRequestedChange("modify", ["add_parity.tcl", "notes.txt"], "Add a parity bit to the UART.")).toBe(true);
		expect(missingRequestedChange("modify", ["rtl/uart_tx.v", "add_parity.tcl"], "Add a parity bit to the UART.")).toBe(false);
	});
	it("asked for, a bench or a script is the change", () => {
		expect(missingRequestedChange("modify", ["sim/tb_uart.sv"], "Write a testbench for the UART.")).toBe(false);
		expect(missingRequestedChange("modify", ["build.tcl"], "Write a Tcl script that builds the project.")).toBe(false);
		expect(missingRequestedChange("modify", ["gen.py"], "Add a Python script that writes the coefficient file.")).toBe(false);
		expect(missingRequestedChange("modify", ["tools/gen.py"], "スクリプトを追加してください")).toBe(false);
	});
	it("without a request the old rule holds", () => {
		expect(missingRequestedChange("modify", ["sim/tb_uart.sv"])).toBe(false);
	});
});

describe("SE5 a block design is not text", () => {
	const ctx = { workspace: os.tmpdir(), exec: realExec, commands: { compile: [], simulate: [] } };
	it.each(["write_file", "edit_text", "replace_lines"])("%s refuses a .bd file and names bd_edit, in English and Japanese", (tool) => {
		expect(protectedRefusal(tool, { path: "hw/hw.srcs/sources_1/bd/top/top.bd" }, ctx)).toBe("hw/hw.srcs/sources_1/bd/top/top.bd is a Vivado block design. Editing it as text breaks it, so nothing was written. Read it with bd_info and change it with bd_edit.");
		expect(protectedRefusal(tool, { path: "top.bd" }, { ...ctx, ja: true })).toBe("top.bd は Vivado のブロックデザインです。テキストとして編集すると壊れるため、何も書き込んでいません。bd_info で読み、bd_edit で変更してください。");
	});
	it("other files are not affected", () => {
		expect(protectedRefusal("write_file", { path: "rtl/bd_wrapper.v" }, ctx)).toBeUndefined();
		expect(protectedRefusal("write_file", { path: "notes.bdx" }, ctx)).toBeUndefined();
	});
});

describe("SE5 a build only when asked", () => {
	it.each([
		"Run synthesis and tell me the utilization.", "Implement the design and check timing.", "Generate a bitstream.",
		"Build the project.", "Does it meet timing at 200 MHz?", "合成してください", "ビットストリームを作ってください", "タイミングを確認して",
	])("%s asks for a build", (request) => expect(asksForBuild(request)).toBe(true));
	it.each([
		"Implement a 4-bit counter.", "Add a debug core that watches the error flag.", "Build me a UART transmitter.", "カウンタを追加してください",
	])("%s does not", (request) => expect(asksForBuild(request)).toBe(false));
	it("build commands are recognised", () => {
		expect(isBuildCommand("vivado -mode batch -source build.tcl")).toBe(true);
		expect(isBuildCommand("vivado -mode batch -source scripts/run_impl.tcl -tclargs top")).toBe(true);
		expect(isBuildCommand("echo launch_runs impl_1 -to_step write_bitstream | vivado -mode tcl")).toBe(true);
		expect(isBuildCommand("vivado -mode batch -source export_bd.tcl")).toBe(false);
		expect(isBuildCommand("git status")).toBe(false);
	});
});

describe("SE5 in a session", () => {
	let root: string;
	beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), "se5-")); });
	afterEach(async () => { await rm(root, { recursive: true, force: true }); await rm(`${root}-runs`, { recursive: true, force: true }); });
	const call = (name: string, body: string) => `@tool ${name}\n${body}\n@end`;
	function fakeModel(replies: string[]) {
		const requests: { messages: { role: string; content: string }[] }[] = [];
		const fetchFn = (async (_u: unknown, init?: { body?: unknown }) => {
			requests.push(JSON.parse(String(init?.body)));
			const content = replies[requests.length - 1] ?? "Done.";
			return new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: "stop" }], usage: { prompt_tokens: 50, completion_tokens: 5 } }), { status: 200, headers: { "content-type": "application/json" } });
		}) as unknown as typeof fetch;
		return { fetchFn, requests };
	}
	function idleAfterWork(session: Session) {
		let worked = false;
		return new Promise<void>((resolve) => {
			const check = (e: SessionEvent) => { if (e.type !== "status") return; if (e.state !== "idle") worked = true; else if (worked) resolve(); };
			session.events.forEach(check); session.subscribe(check);
		});
	}
	const open = (replies: string[], ja: boolean) => {
		const model = fakeModel(replies);
		return createSession({
			id: "se5", agentDir: path.resolve(import.meta.dirname, "../agents/fpga"), workspace: root, server: { baseUrl: "http://fake/v1", model: "fake" },
			commands: { compile: [], simulate: [] }, runsDir: `${root}-runs`, askFirst: true, exec: realExec, fetchFn: model.fetchFn, ...(ja ? { responseLanguage: "ja" as const } : {}),
		}).then((session) => ({ session, model }));
	};
	it.each([false, true])("vivado_build on a request that asks for no build is turned back before it runs (ja=%s)", async (ja) => {
		const { session, model } = await open([call("vivado_build", "top: counter\npart: xc7a35tcpg236-1\nsources: counter.v"), "Not built."], ja);
		const done = idleAfterWork(session);
		session.send("Add an enable input to the counter.");
		await done;
		const results = model.requests[1]!.messages.filter((m) => m.role === "user").map((m) => m.content).join("\n");
		expect(results).toContain(ja
			? "ユーザーはビルド (合成、インプリメンテーション、タイミング、ビットストリーム) を依頼していないため、vivado_build は実行しませんでした。"
			: "The user did not ask for a build (synthesis, implementation, timing or a bitstream), so vivado_build was not run.");
		await session.close();
	}, 60_000);
	it.each([false, true])("a build command the user did not ask for says so on its card (ja=%s)", async (ja) => {
		const { session } = await open([call("run_shell", "command: vivado -mode batch -source build.tcl"), "Not run."], ja);
		const cards: Extract<SessionEvent, { type: "proposal" }>[] = [];
		session.subscribe((e) => { if (e.type === "proposal" && e.state === "pending") { cards.push(e); setTimeout(() => session.resolve(e.id, false), 0); } });
		const done = idleAfterWork(session);
		session.send("Add an enable input to the counter.");
		await done;
		expect(cards[0]?.command).toBe(`${ja ? "ユーザーはビルドを依頼していません。" : "The user did not ask for a build."}\n\nvivado -mode batch -source build.tcl`);
		await session.close();
	}, 60_000);
	it.each(["Could you widen the counter to 12 bits?", "I want the LED to blink at 2 Hz."])("%s with no file changed gets the no-change reminder", async (request) => {
		const { session, model } = await open(["Done.", "Still nothing."], false);
		const done = idleAfterWork(session);
		session.send(request);
		await done;
		// The answer without a change is not accepted at once: the model is reminded once.
		expect(model.requests).toHaveLength(2);
		await session.close();
	}, 60_000);
	it("a question about how to change something is not reminded", async () => {
		const { session, model } = await open(["You would add a register stage."], false);
		const done = idleAfterWork(session);
		session.send("Can you explain how to add a register stage?");
		await done;
		expect(model.requests).toHaveLength(1);
		await session.close();
	}, 60_000);
	it("asked for, a build command's card has no such line", async () => {
		const { session } = await open([call("run_shell", "command: vivado -mode batch -source build.tcl"), "Not run."], false);
		const cards: Extract<SessionEvent, { type: "proposal" }>[] = [];
		session.subscribe((e) => { if (e.type === "proposal" && e.state === "pending") { cards.push(e); setTimeout(() => session.resolve(e.id, false), 0); } });
		const done = idleAfterWork(session);
		session.send("Run synthesis and implementation.");
		await done;
		expect(cards[0]?.command).toBe("vivado -mode batch -source build.tcl");
		await session.close();
	}, 60_000);
});
