// RV3: trim by need, not age (src/context.ts fitToLimit and ContextMeter). Synthetic conversations only.
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { describe, expect, it } from "vitest";
import { ContextMeter, estimateMessagesTokens, fitToLimit, promptLimit, serverPromptLimit, TRIMMED_NOTE_EN, TRIMMED_NOTE_JA, trimContext } from "../src/context.ts";

let id = 0;
const user = (content: string) => ({ role: "user", content, timestamp: 0 }) as unknown as AgentMessage;
const call = (name: string, args: Record<string, unknown>) => ({ role: "assistant", content: [{ type: "toolCall", id: `c${++id}`, name, arguments: args }], timestamp: 0 }) as unknown as AgentMessage;
const result = (toolName: string, text: string, isError = false) => ({ role: "toolResult", toolCallId: `c${id}`, toolName, isError, content: [{ type: "text", text }], timestamp: 0 }) as unknown as AgentMessage;
const step = (name: string, args: Record<string, unknown>, text: string, isError = false) => [call(name, args), result(name, text, isError)];
const text = (m: AgentMessage) => (m.role === "toolResult" ? (m.content as { text: string }[]).map((b) => b.text).join("\n") : "");
const fullView = (file: string, lines: number, width = 60) => `${file}, lines 1-${lines} of ${lines}\n` + Array.from({ length: lines }, (_, i) => `${String(i + 1).padStart(3)}| ${"a".repeat(width)}`).join("\n");
const log = (n: number) => Array.from({ length: n }, (_, i) => `step ${i}: ${"b".repeat(70)}`).join("\n");
const SYSTEM = "You are a careful engineer.";

/** Every tool result in the list follows the call it answers. */
const pairsIntact = (list: AgentMessage[]) => list.every((m, i) => m.role !== "toolResult" || (list[i - 1]?.role === "assistant" || list[i - 1]?.role === "toolResult"));

describe("RV3 fitToLimit", () => {
	it("sends a request that fits unchanged, however old its results are", () => {
		const messages = [user("Look at the logs."), ...step("run_shell", { command: "a" }, log(20)), ...step("run_shell", { command: "b" }, log(20)), ...step("read_file", { path: "x.v" }, fullView("x.v", 30)), user("Thanks.")];
		const fitted = fitToLimit(messages, { limit: 100_000, systemPrompt: SYSTEM });
		expect(fitted.whole).toBe(true);
		expect(fitted.messages).toBe(messages);
		expect(fitted.shortened + fitted.dropped).toBe(0);
	});

	it("shortens old results oldest first, skips a leading licence comment and ends with the trimmed note (EN and JA)", () => {
		const licensed = "a.v, lines 1-40 of 40\n 1| // Copyright (c) 2021 Example Corp.\n 2| // SPDX-License-Identifier: MIT\n 3| //\n" + Array.from({ length: 37 }, (_, i) => `${String(i + 4).padStart(2)}| assign w${i} = r${i};${" ".repeat(40)}`).join("\n");
		const messages = [user("Fix a.v."), ...step("read_file", { path: "a.v" }, licensed), ...step("run_shell", { command: "ls" }, log(40)), ...step("run_shell", { command: "pwd" }, log(10)), ...step("run_shell", { command: "id" }, "ok")];
		const meter = new ContextMeter();
		const whole = meter.estimate(messages, SYSTEM);
		for (const ja of [false, true]) {
			const fitted = fitToLimit(messages, { limit: whole - 200, systemPrompt: SYSTEM, ja });
			expect(fitted.whole).toBe(false);
			expect(fitted.dropped).toBe(0);
			expect(fitted.estimate).toBeLessThanOrEqual(whole - 200);
			const first = text(fitted.messages[2]!);
			expect(first).toContain(ja ? TRIMMED_NOTE_JA : TRIMMED_NOTE_EN);
			expect(first).not.toContain(ja ? TRIMMED_NOTE_EN : TRIMMED_NOTE_JA);
			expect(first).not.toMatch(/Copyright|SPDX/);
			expect(first.startsWith("a.v, lines 1-40 of 40\n 4| assign w0")).toBe(true);
			// Oldest first: the newer log was not needed and stays whole.
			expect(fitted.messages[4]).toBe(messages[4]);
		}
	});

	it("drops whole old steps, never splitting a call from its result, and keeps the request and the last four messages", () => {
		const messages = [user("Debug it."), ...Array.from({ length: 8 }, (_, k) => step("run_shell", { command: `c${k}` }, log(15))).flat(), ...step("run_shell", { command: "last" }, "done")];
		const meter = new ContextMeter();
		const fitted = fitToLimit(messages, { limit: Math.floor(meter.estimate(messages, SYSTEM) / 3), systemPrompt: SYSTEM, meter });
		expect(fitted.dropped).toBeGreaterThan(0);
		expect(fitted.dropped % 2).toBe(0);
		expect(pairsIntact(fitted.messages)).toBe(true);
		expect(fitted.messages[0]).toBe(messages[0]);
		for (const m of messages.slice(-4)) expect(fitted.messages).toContain(m);
		expect(fitted.estimate).toBeLessThanOrEqual(Math.floor(meter.estimate(messages, SYSTEM) / 3));
	});

	it("keeps the newest failing check and the current text of an edited file (its full view and later edits)", () => {
		const view = step("read_file", { path: "rtl/core.v" }, fullView("rtl/core.v", 20));
		const edit = step("edit_text", { path: "rtl/core.v", old: "a", new: "b" }, "Replaced text at line 7 of rtl/core.v.");
		const failing = step("run_sim", { files: "rtl/core.v tb/tb_core.v" }, "Simulation failed: 3 failure lines.\n" + log(12), true);
		const messages = [user("Fix the counter."), ...view, ...step("run_shell", { command: "a" }, log(30)), ...edit, ...failing, ...step("run_shell", { command: "b" }, log(30)), ...step("search_code", { query: "q" }, log(30)), ...step("run_shell", { command: "c" }, "ok")];
		const meter = new ContextMeter();
		const limit = meter.estimate([messages[0]!, ...view, ...edit, ...failing, ...messages.slice(-4)], SYSTEM) + 60;
		// The file's view is well within half the limit, so the half-limit rule does not release it.
		expect(meter.estimate(view, "")).toBeLessThan(limit / 2);
		const fitted = fitToLimit(messages, { limit, systemPrompt: SYSTEM, meter });
		expect(fitted.whole).toBe(false);
		for (const m of [...view, ...edit, ...failing]) expect(fitted.messages).toContain(m);
		expect(fitted.estimate).toBeLessThanOrEqual(limit);
		expect(pairsIntact(fitted.messages)).toBe(true);
	});

	it("gives edited files at most half the limit, releasing the least recently edited first", () => {
		const older = [...step("read_file", { path: "old.v" }, fullView("old.v", 80)), ...step("replace_lines", { path: "old.v", from: 1, to: 1, content: "x" }, "Replaced lines 1-1 of old.v.")];
		const newer = [...step("read_file", { path: "new.v" }, fullView("new.v", 80)), ...step("replace_lines", { path: "new.v", from: 2, to: 2, content: "y" }, "Replaced lines 2-2 of new.v.")];
		const messages = [user("Change both."), ...older, ...newer, ...step("run_shell", { command: "a" }, log(5)), ...step("run_shell", { command: "b" }, "ok")];
		const meter = new ContextMeter();
		// Room for one file's view but not two within half the limit.
		const oneFile = meter.estimate([newer[0]!, newer[1]!], "");
		const limit = Math.floor(oneFile * 1.9);
		const fitted = fitToLimit(messages, { limit, systemPrompt: SYSTEM, meter });
		expect(fitted.messages).toContain(newer[1]);
		expect(fitted.messages).not.toContain(older[1]);
		expect(fitted.estimate).toBeLessThanOrEqual(limit);
	});

	it("protects the current request of a long session with two user requests, not the first one's steps", () => {
		const first = [user("First: list the files."), ...Array.from({ length: 4 }, (_, k) => step("run_shell", { command: `ls ${k}` }, log(20))).flat()];
		const second = user("Second: now fix b.v.");
		const messages = [...first, user("(answer to first)"), second, ...step("read_file", { path: "b.v" }, fullView("b.v", 20)), ...step("edit_text", { path: "b.v", old: "a", new: "b" }, "Replaced text at line 3 of b.v."), ...step("run_shell", { command: "x" }, "ok")];
		const meter = new ContextMeter();
		const limit = Math.floor(meter.estimate(messages, SYSTEM) * 0.5);
		const fitted = fitToLimit(messages, { limit, systemPrompt: SYSTEM, meter, keep: [second] });
		expect(fitted.messages).toContain(second);
		expect(fitted.messages).toContain(messages[0]);
		expect(fitted.messages.filter((m) => m.role === "toolResult" && (m as { toolName: string }).toolName === "run_shell").length).toBeLessThan(5);
		expect(fitted.estimate).toBeLessThanOrEqual(limit);
	});

	it("counts Japanese text one token a character, so a Japanese conversation near the limit is trimmed to fit", () => {
		const ja = "このモジュールはカウンタの値を保持します。".repeat(40);
		const messages = [user("カウンタを直してください。"), ...step("read_file", { path: "README.md" }, `README.md, lines 1-1 of 1\n 1| ${ja}`), ...step("run_shell", { command: "a" }, ja), ...step("run_shell", { command: "b" }, "ok"), ...step("run_shell", { command: "c" }, "ok"), user("続けてください。")];
		const meter = new ContextMeter();
		const limit = meter.estimate(messages, SYSTEM) - 300;
		// At 3 characters a token (the old estimate) it would seem to fit easily; counted properly it does not.
		expect(estimateMessagesTokens(messages, SYSTEM)).toBeLessThan(limit / 2);
		const fitted = fitToLimit(messages, { limit, systemPrompt: SYSTEM, meter, ja: true });
		expect(fitted.whole).toBe(false);
		expect(fitted.estimate).toBeLessThanOrEqual(limit);
		expect(fitted.messages.map(text).join("")).toContain(TRIMMED_NOTE_JA);
	});

	it("cuts one huge recent result to fit, keeping its first line", () => {
		const huge = "Simulation failed: 9000 failure lines.\n" + log(3000);
		const messages = [user("Run it."), ...step("run_shell", { command: "a" }, "ok"), ...step("run_sim", { files: "a.v tb_a.v" }, huge, true)];
		const fitted = fitToLimit(messages, { limit: 4000, systemPrompt: SYSTEM });
		expect(fitted.estimate).toBeLessThanOrEqual(4000);
		const last = text(fitted.messages.at(-1)!);
		expect(last.startsWith("Simulation failed: 9000 failure lines.\n")).toBe(true);
		expect(last.length).toBeLessThan(huge.length);
	});
});

describe("RV3 ContextMeter", () => {
	const messages = [user("Hello."), ...step("run_shell", { command: "a" }, log(40))];
	it("uses 3 characters a token until a report, and keeps it when the server reports no usage", () => {
		const meter = new ContextMeter();
		const before = meter.estimate(messages, SYSTEM);
		meter.noteSent(messages, SYSTEM);
		meter.noteReported(0);
		meter.noteReported(undefined);
		expect(meter.calibrated).toBe(false);
		expect(meter.charsPerToken).toBe(3);
		expect(meter.estimate(messages, SYSTEM)).toBe(before);
	});
	it("calibrates from the reported prompt tokens, clamped to 2.5-4.0, and counts unmeasured text at 2.5", () => {
		const meter = new ContextMeter();
		const at3 = meter.estimate(messages, SYSTEM);
		meter.noteSent(messages, SYSTEM);
		meter.noteReported(Math.round(at3 * 3 / 3.6));
		expect(meter.charsPerToken).toBeCloseTo(3.6, 1);
		expect(meter.estimate(messages, SYSTEM)).toBeLessThan(at3);
		const added = step("run_shell", { command: "b" }, log(40));
		const grown = [...messages, ...added];
		// The new step was not in the measured request: it counts at the safe 2.5.
		expect(meter.estimate(grown, SYSTEM) - meter.estimate(messages, SYSTEM)).toBeGreaterThan(new ContextMeter().estimate(added, "") * 3 / 2.5 - 5);
		meter.noteSent(grown, SYSTEM);
		meter.noteReported(1);
		expect(meter.charsPerToken).toBe(4);
		meter.noteSent(grown, SYSTEM);
		meter.noteReported(10_000_000);
		expect(meter.charsPerToken).toBe(2.5);
	});
	it("derives the limit from the window, the reply cap and a 5% margin", () => {
		expect(promptLimit(16_384, 2_500)).toBe(13_064);
		expect(serverPromptLimit({ baseUrl: "http://remote/v1", model: "m", contextTokens: 16_384, maxTokens: 2_500 })).toBe(13_064);
	});
});

describe("RV3 keeps the exported trimContext", () => {
	it("still trims by age when called directly", () => {
		const messages = [user("Go."), ...Array.from({ length: 5 }, (_, k) => step("run_shell", { command: `c${k}` }, log(10))).flat()];
		const trimmed = trimContext(messages);
		expect(text(trimmed[2]!)).toContain("(older output trimmed)");
	});
});
