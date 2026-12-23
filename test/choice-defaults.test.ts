import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { choicesUnanswered, choicesReminder } from "../src/choice-defaults.ts";
import { createSession } from "../src/session.ts";

// RFSoC board t01 (every graded round): "which frequencies can I choose?" answered with the values in use and nothing about
// which can be chosen. The answer text below is the shape of every cd49f011 answer.
const T01 = "Where are the RF reference clocks (LMK and LMX) set up for the RFSoC base overlay, and which frequencies can I choose?";
const ANSWER = "They are set up in base.py.\n- The **LMK** clock is set to **245.76 MHz**.\n- The **LMX** clock is set to **491.52 MHz**.";
const JA_Q = "RFSoC base オーバーレイの LMK と LMX の参照クロックはどこで設定され、どの周波数を選べますか?";

describe("values in use given as the answer to which values can be chosen", () => {
	it("flags values with nothing about choosing (EN and JA)", () => {
		const found = choicesUnanswered(T01, ANSWER);
		expect(found).toEqual({ values: ["245.76", "491.52"] });
		expect(choicesReminder(found!, false)).toContain("says nothing about which can be chosen");
		expect(choicesReminder(found!, true)).toContain("どの値を選べるかに触れていません");
		expect(choicesUnanswered(JA_Q, "LMK は 245.76 MHz、LMX は 491.52 MHz です。")).toBeDefined();
		// A unitless decimal (a version) is ignored when values with a unit are given; it neither flags nor hides.
		expect(choicesUnanswered(T01, `${ANSWER}\nThis is for PYNQ 3.0.`)).toEqual({ values: ["245.76", "491.52"] });
	});
	it("allows answers that give choices or alternatives, requests not asking for choices, and answers with no values", () => {
		expect(choicesUnanswered(T01, `${ANSWER}\nOther choices: LMK 500.0 MHz, LMX 4000.0 MHz (packages/tics/tics/).`)).toBeUndefined();
		expect(choicesUnanswered(T01, "LMK: 245.76 or 500.0 MHz; LMX: 491.52 / 4000.0 MHz.")).toBeUndefined();
		expect(choicesUnanswered("Where are the RF reference clocks set up?", ANSWER)).toBeUndefined();
		expect(choicesUnanswered(T01, "They are set up in base.py by init_rf_clks.")).toBeUndefined();
		expect(choicesUnanswered(JA_Q, "LMK は 245.76 MHz または 500.0 MHz を選べます。")).toBeUndefined();
	});
	it("allows a stated single choice and a stated unknown (EN and JA)", () => {
		expect(choicesUnanswered(T01, `${ANSWER}\nThese are fixed: no other register files exist.`)).toBeUndefined();
		expect(choicesUnanswered(T01, `${ANSWER}\nThe other choices are unknown: I did not find a list of accepted values.`)).toBeUndefined();
		expect(choicesUnanswered(JA_Q, "LMK は 245.76 MHz、LMX は 491.52 MHz のみ対応しています。")).toBeUndefined();
		expect(choicesUnanswered(JA_Q, "LMK は 245.76 MHz、LMX は 491.52 MHz です。他の選択肢は不明です。")).toBeUndefined();
	});
});

// Real createSession with a scripted model: the values-only answer is sent back once with the reminder; a second
// values-only answer ends the turn (bounded, nothing withheld). EN and JA.
describe("session: one reminder, then the answer stands", () => {
	const PY = "class Base:\n    def init_rf_clks(self, lmk_freq=245.76, lmx_freq=491.52):\n        xrfclk.set_ref_clks(lmk_freq=lmk_freq, lmx_freq=lmx_freq)\n";
	for (const [lang, prompt, defaultsOnly, reminderText] of [
		["en", T01, ANSWER, "says nothing about which can be chosen"],
		["ja", JA_Q, "LMK は 245.76 MHz、LMX は 491.52 MHz です。", "どの値を選べるかに触れていません"],
	] as const) {
		it(`[${lang}] values-only answer gets one reminder`, async () => {
			const root = await mkdtemp(path.join(os.tmpdir(), "choices-"));
			try {
				const workspace = path.join(root, "work");
				await mkdir(path.join(workspace, "base"), { recursive: true });
				await writeFile(path.join(workspace, "base", "base.py"), PY);
				const agentDir = path.join(root, "agents", "fpga");
				await mkdir(agentDir, { recursive: true });
				await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "FPGA", tools: ["read_file", "search_code"], smallFileLines: 0 }));
				await writeFile(path.join(agentDir, "prompt.md"), "FPGA.\n");
				const replies = ["@tool read_file\npath: base/base.py\n@end", defaultsOnly, defaultsOnly, "Final."];
				const requests: { messages: { role: string; content: unknown }[] }[] = [];
				const fetchFn = (async (_u: unknown, init?: { body?: unknown }) => {
					requests.push(JSON.parse(String(init?.body)));
					return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: replies[requests.length - 1] ?? "Done." }, finish_reason: "stop" }] }), { status: 200, headers: { "content-type": "application/json" } });
				}) as unknown as typeof fetch;
				const session = await createSession({
					id: "c", agentDir, workspace, server: { baseUrl: "http://fake/v1", model: "fake" }, commands: { compile: [], simulate: [] },
					runsDir: path.join(root, "runs"), askFirst: true, verifyAfterEdit: false, fetchFn, ...(lang === "ja" ? { responseLanguage: "ja" as const } : {}),
					exec: async () => ({ code: 0, stdout: "", stderr: "", timedOut: false, notFound: false }),
				});
				await new Promise<void>((resolve) => {
					let worked = false;
					session.subscribe((e) => { if (e.type !== "status") return; if (e.state !== "idle") worked = true; else if (worked) resolve(); });
					session.send(prompt, prompt);
				});
				const reminders = requests.filter((r) => String(r.messages.at(-1)?.content).includes(reminderText));
				expect(reminders).toHaveLength(1);
				// Bounded: the second values-only answer ends the turn; no third model call.
				expect(requests).toHaveLength(3);
			} finally { await rm(root, { recursive: true, force: true }); }
		});
	}
});
