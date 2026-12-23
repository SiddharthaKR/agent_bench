import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { asksForChange, caseCoverage, casesReminder, limitsToNamedFiles, missingRequestedChange, requestedParameterCases, uncoveredCases } from "../src/completion.ts";
import { createSession } from "../src/session.ts";
import type { SessionEvent } from "../src/shared/api.ts";
import type { Session } from "../src/shared/engine.ts";
import type { Exec } from "../src/types.ts";

describe("requested change (Daily H8)", () => {
	it("is missing for a modify or debug request with no changed project file", () => {
		expect(missingRequestedChange("modify", [])).toBe(true);
		expect(missingRequestedChange("debug", [])).toBe(true);
		expect(missingRequestedChange("modify", ["rtl/a.v"])).toBe(false);
		// A repair is a design change: a new testbench alone does not make it.
		expect(missingRequestedChange("debug", ["tb/tb_counter.sv"])).toBe(true);
		expect(missingRequestedChange("debug", ["tb/tb_counter.sv", "rtl/counter.sv"])).toBe(false);
		// Adding a testbench is the change when that is what was asked.
		expect(missingRequestedChange("modify", ["tb_counter.sv"])).toBe(false);
		for (const op of ["read-only", "verify", "unclear"] as const) expect(missingRequestedChange(op, [])).toBe(false);
	});
});

describe("an explicit change instruction in the request", () => {
	it("finds an imperative change clause in English and Japanese", () => {
		for (const text of ["Add a clear input to ff.v.", "The counter never latches at 8. Find the cause, fix it, and show it works.", "check.tcl only prints pass. Make it also print WNS.", "Please update the driver.", "Edit rtl/c.sv", "counter.sv のバグを直して", "rtl/c.sv を編集してください。", "原因を見つけて修正してください。", "check.tcl は PASS か FAIL しか表示しません。WNS も表示するようにしてください。"]) expect(asksForChange(text), text).toBe(true);
	});
	it("does not treat a question that mentions a change word as an instruction", () => {
		for (const text of ["What value is PROBE_SEED set to? Read the file.", "Where are the clocks set up?", "Did it meet timing?", "PROBE_SEED はいくつに設定されていますか？", "どのようにして WNS を表示していますか？", "Explain how the fix works."]) expect(asksForChange(text), text).toBe(false);
	});
});

describe("a request limited to the files it names (Codex CR-05)", () => {
	it("finds the limit in English and Japanese, and not in an ordinary request", () => {
		for (const request of ["Only look at regs.v: where is LMK set?", "Look only at base.bd and tell me the clocks.", "Check just this file for the register map.", "Search only in rtl/top.sv.", "Read regs.v and nothing else.", "Do not look at other files: what does regs.v do?", "regs.v だけを見て、LMK の設定場所を教えてください。", "このファイルのみを調べてください。", "他のファイルは見ないでください。"]) expect(limitsToNamedFiles(request), request).toBe(true);
		for (const request of ["Where are the LMK clocks set up? Start with base.bd.", "List the registers of regs.v.", "The counter only wraps at 8: fix it.", "regs.v のレジスタを一覧にしてください。"]) expect(limitsToNamedFiles(request), request).toBe(false);
	});
});

describe("reported parameter cases (Daily H4)", () => {
	const rtl = "module m #(parameter integer WIDTH = 8, parameter [3:0] MODE = 1)();\nparameter  LIMIT = 2**17-1;\nlocalparam STEP = 2;\nendmodule\n";
	const vhdl = "entity e is generic (DEPTH : natural := 4; NAME : string := \"x\"); end;";
	it("takes values the request gives for parameters the design declares", () => {
		expect(requestedParameterCases("It never latches when LIMIT is 8 or 16: the count wraps.", [rtl])).toEqual([{ name: "LIMIT", values: ["8", "16"] }]);
		expect(requestedParameterCases("Fails with WIDTH=12 and MODE = 3.", [rtl])).toEqual([{ name: "WIDTH", values: ["12"] }, { name: "MODE", values: ["3"] }]);
		expect(requestedParameterCases("DEPTH が 2 のとき動きません。", [vhdl])).toEqual([{ name: "DEPTH", values: ["2"] }]);
	});
	it("ignores names the design does not declare as parameters, and parameters given no value", () => {
		expect(requestedParameterCases("The counter fails at 8 and 16.", [rtl])).toEqual([]);
		expect(requestedParameterCases("Explain LIMIT.", [rtl])).toEqual([]);
		expect(requestedParameterCases("STEP is 4 here.", [rtl])).toEqual([]);
	});
	it("counts a case covered only when a simulated input visibly sets it", () => {
		const cases = [{ name: "LIMIT", values: ["8", "16"] }];
		expect(uncoveredCases(cases, ["m #(.LIMIT(8)) a(); m #(.LIMIT( 16 )) b();"])).toEqual([]);
		expect(uncoveredCases(cases, ["defparam a.LIMIT = 8;"])).toEqual([{ name: "LIMIT", values: ["16"] }]);
		expect(uncoveredCases(cases, ["m a(); // default"])).toEqual(cases);
		expect(uncoveredCases([{ name: "DEPTH", values: ["2"] }], ["u: entity work.e generic map (DEPTH => 2);"])).toEqual([]);
	});
	// Codex CR-04: a comment is not a run setting, and a case set only by a failing run is exercised, not passed.
	it("ignores overrides inside comments", () => {
		const cases = [{ name: "LIMIT", values: ["8", "16"] }];
		expect(uncoveredCases(cases, ["m a(); // m #(.LIMIT(8)) b();\n/* m #(.LIMIT(16)) c(); */"])).toEqual(cases);
		expect(uncoveredCases([{ name: "DEPTH", values: ["2"] }], ["entity tb is end; architecture a of tb is begin\n-- u: entity work.e generic map (DEPTH => 2);\nend;"])).toEqual([{ name: "DEPTH", values: ["2"] }]);
	});
	it("keeps cases set only by failing runs apart from cases no run set", () => {
		const cases = [{ name: "LIMIT", values: ["8", "16", "7"] }];
		expect(caseCoverage(cases, [{ passed: false, texts: ["m #(.LIMIT(8)) a();"], at: 1 }, { passed: true, texts: ["m #(.LIMIT(16)) a();"], at: 2 }]))
			.toEqual({ open: [{ name: "LIMIT", values: ["7"] }], failing: [{ name: "LIMIT", values: ["8"] }] });
	});
});

describe("requested change in a session (RFSoC board t05 shape)", () => {
	let root: string;
	const okExec: Exec = async () => ({ code: 0, stdout: "", stderr: "", timedOut: false, notFound: false });
	const simExec: Exec = async (command) => {
		const tb = await fs.readFile(path.join(root, "work", "tb.v"), "utf8").catch(() => "");
		if (command === "iverilog") return { code: tb.includes("SYNTAXERR") ? 1 : 0, stdout: "", stderr: tb.includes("SYNTAXERR") ? "tb.v:1: syntax error" : "", timedOut: false, notFound: false };
		return { code: 0, stdout: tb.includes("FAILME") ? "FAIL: wrapped" : "PASS: latched", stderr: "", timedOut: false, notFound: false };
	};
	const sent: string[] = [];
	const fake = (replies: string[]) => {
		let n = 0;
		return (async (_url: unknown, init?: { body?: unknown }) => (sent.push(String(init?.body ?? "")), new Response(JSON.stringify({ choices: [{ message: { content: replies[n++] ?? "Done." }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 5 } }), { status: 200, headers: { "content-type": "application/json" } }))) as unknown as typeof fetch;
	};
	const idle = (session: Session) => new Promise<void>((resolve) => {
		let worked = false;
		const off = session.subscribe((e) => { if (e.type !== "status") return; if (e.state !== "idle") worked = true; else if (worked) { off(); resolve(); } });
	});
	const open = async (replies: string[], ja = false, tools = ["read_file", "edit_text"], exec: Exec = okExec) => {
		root = await fs.mkdtemp(path.join(os.tmpdir(), "completion-"));
		const workspace = path.join(root, "work");
		await fs.mkdir(path.join(root, "agents", "fpga"), { recursive: true });
		await fs.mkdir(workspace, { recursive: true });
		await fs.writeFile(path.join(root, "agents", "fpga", "agent.json"), JSON.stringify({ name: "FPGA agent", tools, smallFileLines: 0 }));
		await fs.writeFile(path.join(root, "agents", "fpga", "prompt.md"), "You are an engineer.\n");
		await fs.writeFile(path.join(workspace, "c.v"), "module c;\nparameter W = 3;\nendmodule\n");
		const fetchFn = fake(replies);
		return createSession({ id: "s1", agentDir: path.join(root, "agents", "fpga"), workspace, server: { baseUrl: "http://fake/v1", model: "fake" }, commands: { compile: ["iverilog", "-o", "{out}", "{files}"], simulate: ["vvp", "{out}"] }, runsDir: path.join(root, "runs"), askFirst: false, exec, fetchFn, ...(ja ? { responseLanguage: "ja" as const } : {}) });
	};
	afterEach(() => fs.rm(root, { recursive: true, force: true }));
	const agentText = (session: Session) => (session.events.filter((e) => e.type === "agent").pop() as Extract<SessionEvent, { type: "agent" }> | undefined)?.text ?? "";

	it("asks once for the change, then states that nothing was changed", async () => {
		const session = await open(["@tool read_file\npath: c.v\n@end", "The cause is the width. The counter works as expected now.", "The width is too small for 8."]);
		const done = idle(session);
		session.send("The counter in c.v never latches at 8: it wraps to 0 instead. Find the cause and fix it.");
		await done;
		const notes = session.events.filter((e) => e.type === "note").map((e) => (e as { text: string }).text).join("\n");
		expect(notes).toMatch(/no project file has been changed/i);
		const answer = agentText(session);
		expect(answer).toContain("The width is too small for 8.");
		expect(answer).toMatch(/no project file was changed in this turn/i);
	});
	it("adds nothing when the requested change was made", async () => {
		const session = await open(["@tool edit_text\npath: c.v\n---\nparameter W = 3;\n=======\nparameter W = 4;\n@end", "Widened W to 4."]);
		const done = idle(session);
		session.send("Fix c.v: W is too narrow.");
		await done;
		expect(agentText(session)).toBe("Widened W to 4.");
	});
	it("says it in Japanese for a Japanese session", async () => {
		const session = await open(["@tool read_file\npath: c.v\n@end", "原因は幅です。", "幅が足りません。"], true);
		const done = idle(session);
		session.send("c.v のカウンタが 8 でラッチしません。原因を見つけて修正してください。");
		await done;
		expect(agentText(session)).toMatch(/変更されていない/);
	});
	it("leaves a question alone", async () => {
		const session = await open(["@tool read_file\npath: c.v\n@end", "W is 3."]);
		const done = idle(session);
		session.send("What is W in c.v?");
		await done;
		expect(agentText(session)).toBe("W is 3.");
	});
	it("asks for the reported parameter values when only the default was simulated (Daily H4)", async () => {
		const tools = ["read_file", "edit_text", "write_file", "run_sim"];
		const tbDefault = "@tool write_file\npath: tb.v\n---\nmodule tb; c dut(); initial $display(\"PASS\"); endmodule\n@end";
		const tbCases = "@tool write_file\npath: tb.v\n---\nmodule tb; c #(.W(8)) dut(); initial $display(\"PASS\"); endmodule\n@end";
		const session = await open(["@tool edit_text\npath: c.v\n---\nparameter W = 3;\n=======\nparameter W = 4;\n@end", tbDefault, "@tool run_sim\nfiles: c.v tb.v\n@end", "Fixed and verified.", tbCases, "@tool run_sim\nfiles: c.v tb.v\n@end", "Fixed; W = 8 simulated."], false, tools, simExec);
		const done = idle(session);
		session.send("The counter in c.v never latches when W is 8: it wraps. Find the cause and fix it.");
		await done;
		const notes = session.events.filter((e) => e.type === "note").map((e) => (e as { text: string }).text).join("\n");
		expect(notes).toMatch(/names the cases W = 8/);
		expect(agentText(session)).toBe("Fixed; W = 8 simulated.");
	});
	it("states the open cases when the agent still does not simulate them", async () => {
		const tools = ["read_file", "edit_text", "write_file", "run_sim"];
		const tbDefault = "@tool write_file\npath: tb.v\n---\nmodule tb; c dut(); initial $display(\"PASS\"); endmodule\n@end";
		const session = await open(["@tool edit_text\npath: c.v\n---\nparameter W = 3;\n=======\nparameter W = 4;\n@end", tbDefault, "@tool run_sim\nfiles: c.v tb.v\n@end", "Fixed and verified.", "It is fixed."], true, tools);
		const done = idle(session);
		session.send("c.v のカウンタは W が 8 のときラッチしません。原因を見つけて修正してください。");
		await done;
		const answer = agentText(session);
		expect(answer).toContain("It is fixed.");
		expect(answer).toMatch(/W = 8 の場合は.*確認されていません/);
		// RFSoC board t05 c7880aa4-s1: the card said "passed" next to an answer saying the cases were not verified.
		const card = session.events.filter((e) => e.type === "walkthrough").pop() as Extract<SessionEvent, { type: "walkthrough" }>;
		expect(card.verification).toBe("incomplete");
		expect(card.evidence?.unverified).toContain("依頼の W = 8 の場合はシミュレーションで確認されていません");
	});
	const simTools = ["read_file", "edit_text", "write_file", "run_sim"];
	const fix = "@tool edit_text\npath: c.v\n---\nparameter W = 3;\n=======\nparameter W = 4;\n@end";
	const tb = (body: string) => `@tool write_file\npath: tb.v\n---\nmodule tb; ${body} initial $display("PASS"); endmodule\n@end`;
	const sim = "@tool run_sim\nfiles: c.v tb.v\n@end";
	const ask = "The counter in c.v never latches when W is 8: it wraps. Find the cause and fix it.";
	const notesOf = (session: Session) => session.events.filter((e) => e.type === "note").map((e) => (e as { text: string }).text).join("\n");
	// Codex 23:28 (CR-16): the turn's card for reported cases, in English and Japanese.
	const cardOf = (session: Session, nth = -1) => session.events.filter((e) => e.type === "walkthrough").at(nth) as Extract<SessionEvent, { type: "walkthrough" }>;
	const ask16 = (ja: boolean) => ja ? "c.v のカウンタは W が 8 または 16 のときラッチしません。原因を見つけて修正してください。" : "The counter in c.v never latches when W is 8 or 16: it wraps. Find the cause and fix it.";
	it("never shows passed for partial coverage, shows passed when every value ran in a passing simulation, and keeps failed runs visible (CR-16)", async () => {
		for (const ja of [false, true]) {
			const partial = await open([fix, tb("c #(.W(8)) dut();"), sim, "Fixed.", "Fixed."], ja, simTools, simExec);
			let done = idle(partial);
			partial.send(ask16(ja));
			await done;
			expect(cardOf(partial).verification, "partial").toBe("incomplete");
			expect(cardOf(partial).evidence?.unverified.join("\n")).toContain(ja ? "依頼の W = 16 の場合はシミュレーションで確認されていません" : "Reported cases W = 16 not exercised by a simulation");
			await fs.rm(root, { recursive: true, force: true });
			const both = await open([fix, tb("c #(.W(8)) a(); c #(.W(16)) b();"), sim, "Fixed."], ja, simTools, simExec);
			done = idle(both);
			both.send(ask16(ja));
			await done;
			expect(cardOf(both).verification, "both").toBe("passed");
			expect(cardOf(both).evidence?.unverified ?? []).toEqual([]);
			await fs.rm(root, { recursive: true, force: true });
			const failing = await open([fix, tb("c #(.W(8)) a(); c #(.W(16)) b(); FAILME"), sim, "Fixed.", "Fixed."], ja, simTools, simExec);
			done = idle(failing);
			failing.send(ask16(ja));
			await done;
			expect(cardOf(failing).verification, "failing").toBe("failed");
			expect(cardOf(failing).evidence?.unverified.join("\n")).toContain(ja ? "失敗したシミュレーションでのみ実行されました" : "ran only in failing simulations");
			await fs.rm(root, { recursive: true, force: true });
		}
	});

	it("does not carry a turn's open cases into the next turn's card (CR-16)", async () => {
		for (const ja of [false, true]) {
			const session = await open([fix, tb("c dut();"), sim, "Fixed.", "Fixed.", "@tool edit_text\npath: c.v\n---\nparameter W = 4;\n=======\nparameter W = 5;\n@end", sim, "Changed."], ja, simTools, simExec);
			let done = idle(session);
			session.send(ask16(ja));
			await done;
			expect(cardOf(session).verification).toBe("incomplete");
			done = idle(session);
			session.send(ja ? "c.v の W の既定値を 5 に変更してください。" : "Change the default of W in c.v to 5.");
			await done;
			const second = cardOf(session);
			expect(second.verification).toBe("passed");
			expect(second.evidence?.unverified ?? []).toEqual([]);
			await fs.rm(root, { recursive: true, force: true });
		}
	});

	it("does not count an override whose testbench did not compile (Codex CR-04)", async () => {
		const session = await open([fix, tb("c #(.W(8)) dut(); SYNTAXERR"), sim, "Fixed.", "Fixed."], false, simTools, simExec);
		const done = idle(session);
		session.send(ask);
		await done;
		expect(notesOf(session)).toMatch(/names the cases W = 8/);
		expect(agentText(session)).toMatch(/W = 8 were not exercised/);
	});
	it("does not count an override written after the last run (Codex CR-04)", async () => {
		const session = await open([fix, tb("c dut();"), sim, tb("c #(.W(8)) dut();"), "Fixed.", "Fixed."], false, simTools, simExec);
		const done = idle(session);
		session.send(ask);
		await done;
		expect(notesOf(session)).toMatch(/names the cases W = 8/);
	});
	it("does not count an override in a comment (Codex CR-04)", async () => {
		const session = await open([fix, tb("c dut(); // c #(.W(8)) other();"), sim, "Fixed.", "Fixed."], false, simTools, simExec);
		const done = idle(session);
		session.send(ask);
		await done;
		expect(notesOf(session)).toMatch(/names the cases W = 8/);
	});
	it("says a case ran only in a failing simulation, in English and Japanese (Codex CR-04)", async () => {
		for (const ja of [false, true]) {
			const session = await open([fix, tb("c #(.W(8)) dut(); // FAILME"), sim, "Fixed.", "Fixed."], ja, simTools, simExec);
			const done = idle(session);
			session.send(ja ? "c.v のカウンタは W が 8 のときラッチしません。原因を見つけて修正してください。" : ask);
			await done;
			expect(notesOf(session)).not.toMatch(/names the cases|挙げられていますが/);
			expect(agentText(session)).toMatch(ja ? /W = 8 の場合は.*失敗したシミュレーション/ : /W = 8 ran only in failing simulations/);
			await fs.rm(root, { recursive: true, force: true });
		}
	});
	it("does not count a run made before a later design edit (Codex CR-04, review 3)", async () => {
		const edit2 = "@tool edit_text\npath: c.v\n---\nparameter W = 4;\n=======\nparameter W = 5;\n@end";
		const session = await open([fix, tb("c #(.W(8)) dut();"), sim, edit2, tb("c #(.W(16)) dut();"), sim, "Fixed.", "Fixed."], false, simTools, simExec);
		const done = idle(session);
		session.send("The counter in c.v never latches when W is 8 or 16: it wraps. Find the cause and fix it.");
		await done;
		expect(notesOf(session)).toMatch(/names the cases W = 8, but/);
		expect(agentText(session)).toMatch(/W = 8 were not exercised/);
		expect(agentText(session)).not.toMatch(/W = 8, 16/);
	});
	it("keeps a search to the named file when the request limits the work to it, in English and Japanese (Codex CR-05)", async () => {
		const searchC = "@tool search_code\npattern: LMK\npath: rtl/c.v\n@end";
		const resultOf = (session: Session) => (session.events.filter((e) => e.type === "step" && (e as { tool?: string }).tool === "search_code").pop() as { result?: string } | undefined)?.result ?? "";
		for (const [request, ja, widened] of [["Only look at rtl/c.v: where is LMK set?", false, false], ["rtl/c.v だけを見て、LMK の設定場所を教えてください。", true, false], ["Where is LMK set? Start with rtl/c.v.", false, true]] as const) {
			const session = await open([searchC, "Not in c.v."], ja, ["read_file", "search_code"]);
			await fs.mkdir(path.join(root, "work", "rtl"), { recursive: true });
			await fs.writeFile(path.join(root, "work", "rtl", "c.v"), "module c;\nendmodule\n");
			await fs.writeFile(path.join(root, "work", "rtl", "clocks.py"), "LMK = 245.76\n");
			const done = idle(session);
			session.send(request);
			await done;
			expect(resultOf(session).includes("nearest enclosing folder"), request).toBe(widened);
			await fs.rm(root, { recursive: true, force: true });
		}
	});
	// Daily c6d8-s1 t05: nothing changed, the default bench passed, and "the fix works" went out with only the change status.
	it("checks the reported cases when nothing was changed, in English and Japanese", async () => {
		for (const ja of [false, true]) {
			const session = await open(["@tool read_file\npath: c.v\n@end", tb("c dut();"), sim, "Already fixed: the simulation passed.", "Already fixed: the simulation passed.", "Already fixed."], ja, simTools, simExec);
			const done = idle(session);
			session.send("The counter in c.v never latches when W is 8 or 16: it wraps. Find the cause and fix it.");
			await done;
			expect(notesOf(session)).toMatch(ja ? /挙げられていますが|W = 8/ : /names the cases W = 8, 16/);
			// RFSoC board t05 c7880aa4-s1: the reminder names a new bench for the first value, beside the design.
			expect(notesOf(session)).toContain("@tool tb_skeleton\ndesign: c.v\npath: tb_c_w_8.sv\nparameters: W=8\n@end");
			expect(sent.join("\n")).toContain(JSON.stringify("@tool tb_skeleton\ndesign: c.v\npath: tb_c_w_8.sv\nparameters: W=8\n@end").slice(1, -1));
			const answer = agentText(session);
			expect(answer).toMatch(ja ? /プロジェクトのファイルは変更されていない/ : /no project file was changed in this turn/);
			expect(answer).toMatch(ja ? /W = 8, 16 の場合は、このターンのシミュレーションで確認されていません/ : /W = 8, 16 were not exercised/);
			await fs.rm(root, { recursive: true, force: true });
		}
	});
	// Daily t09 (c6d8-s1, b711-s3): the model built, was declined, and never opened the script the request names.
	it("names the requested file that is still unchanged in the change reminder, in English and Japanese", async () => {
		for (const ja of [false, true]) {
			const session = await open(["I will now modify c.v. Let me proceed.", "Done."], ja);
			const done = idle(session);
			session.send(ja ? "c.v の W を 8 に変更してください。" : "Make W in c.v equal to 8.");
			await done;
			expect(notesOf(session)).toMatch(ja ? /c\.v を read_file で読み、edit_text で変更してください/ : /The request names c\.v: read it with read_file, then change it with edit_text\./);
			await fs.rm(root, { recursive: true, force: true });
		}
	});
	// Codex CR-09: c6d8-s1 t05's own words. The success sentence leaves the answer and the history; the diagnosis stays.
	it("withholds the observed 'already fixed' claim when nothing changed, keeps a verified fix, in English and Japanese", async () => {
		for (const ja of [false, true]) {
			const claim = ja ? "この問題はすでに修正されています。" : "The issue was already fixed in the code by casting the counter.";
			const diag = ja ? "原因はカウンタの幅です。" : "The cause is the counter width.";
			const session = await open(["@tool read_file\npath: c.v\n@end", `${diag} ${claim}`, `${diag} ${claim}`, `${diag} ${claim}`], ja);
			const done = idle(session);
			session.send(ja ? "c.v のカウンタは 8 で折り返します。原因を見つけて修正してください。" : "The counter in c.v wraps at 8. Find the cause and fix it.");
			await done;
			const answer = agentText(session);
			expect(answer).toContain(diag);
			expect(answer).not.toContain(claim);
			expect(answer).toMatch(ja ? /修正済みと述べていましたが/ : /said the problem was fixed, but no file was changed/);
			// The next turn's request carries the withheld answer, not the claim.
			sent.length = 0;
			const again = idle(session);
			session.send(ja ? "続けてください。" : "Go on.");
			await again;
			expect(sent.length).toBeGreaterThan(0);
			expect(sent.join("\n")).toContain(JSON.stringify(diag).slice(1, -1));
			expect(sent.join("\n")).not.toContain(JSON.stringify(claim).slice(1, -1));
			await fs.rm(root, { recursive: true, force: true });
		}
		const fixed = await open(["@tool read_file\npath: c.v\n@end", fix, "The width was too small. The issue was already fixed in c.v by widening W."]);
		const done = idle(fixed);
		fixed.send("The counter in c.v wraps at 8. Find the cause and fix it.");
		await done;
		expect(agentText(fixed)).toContain("The issue was already fixed in c.v by widening W.");
	});
	// Codex CR-09 residual: c6d8-s1 t05's second sentence, "The simulation passed, confirming that the fix works.", stayed
	// next to the status saying nothing was changed, and stayed in the history the next turn reads.
	it("withholds the second-sentence success claim when nothing changed, from the answer and the history, in English and Japanese", async () => {
		for (const ja of [false, true]) {
			const diag = ja ? "原因はカウンタの幅です。" : "The cause is the counter width.";
			const claim = ja ? "シミュレーションは成功し、修正が正しく動作することを確認しました。" : "The simulation passed, confirming that the fix works.";
			const reply = `${diag} ${claim}`;
			const session = await open(["@tool read_file\npath: c.v\n@end", reply, reply, reply], ja);
			const done = idle(session);
			session.send(ja ? "c.v のカウンタは 8 で折り返します。原因を見つけて修正してください。" : "The counter in c.v wraps at 8. Find the cause and fix it.");
			await done;
			const answer = agentText(session);
			expect(answer).toContain(diag);
			expect(answer).not.toContain(claim);
			expect(answer).toMatch(ja ? /結果が動作する、または確認されたと述べていましたが/ : /said the result works or was confirmed, but this turn's checks do not show/);
			expect(answer).toMatch(ja ? /依頼された変更はまだ行われていません|変更されていない/ : /no project file was changed/);
			sent.length = 0;
			const again = idle(session);
			session.send(ja ? "続けてください。" : "Go on.");
			await again;
			expect(sent.join("\n")).toContain(JSON.stringify(diag).slice(1, -1));
			expect(sent.join("\n")).not.toContain(JSON.stringify(claim).slice(1, -1));
			await fs.rm(root, { recursive: true, force: true });
		}
	});
	it("withholds a success claim when the reported case ran in no passing simulation, and keeps it once a passing run set the case", async () => {
		const claim = "The simulation passed, confirming that the fix works.";
		const open8 = await open([fix, tb("c dut();"), sim, `Widened W. ${claim}`, `Widened W. ${claim}`], false, simTools, simExec);
		let done = idle(open8);
		open8.send(ask);
		await done;
		expect(agentText(open8)).toContain("Widened W.");
		expect(agentText(open8)).not.toContain(claim);
		expect(agentText(open8)).toMatch(/W = 8 were not exercised/);
		await fs.rm(root, { recursive: true, force: true });
		const covered = await open([fix, tb("c #(.W(8)) dut();"), sim, `Widened W. ${claim}`], false, simTools, simExec);
		done = idle(covered);
		covered.send(ask);
		await done;
		expect(agentText(covered)).toContain(`Widened W. ${claim}`);
		expect(agentText(covered)).not.toMatch(/Not confirmed/);
	});
});

describe("the cases reminder names a ready bench (RFSoC board t05 c7880aa4-s1)", () => {
	it("gives a tb_skeleton call for the first missing value when the design is known, in English and Japanese", () => {
		const cases = [{ name: "LATCH_VALUE", values: ["8", "16"] }];
		const call = "@tool tb_skeleton\ndesign: ip/rtl/counter.sv\npath: ip/rtl/tb_counter_latch_value_8.sv\nparameters: LATCH_VALUE=8\n@end";
		for (const ja of [false, true]) {
			const text = casesReminder(cases, ja, { design: "ip/rtl/counter.sv", module: "counter" });
			expect(text).toContain(call);
			expect(text).toContain(ja ? "残りの値" : "then the same for the other values");
			expect(casesReminder(cases, ja)).not.toContain("@tool");
		}
	});
});
