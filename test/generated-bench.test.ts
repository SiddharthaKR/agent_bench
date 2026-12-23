import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createSession } from "../src/session.ts";
import type { SessionEvent } from "../src/shared/api.ts";
import type { Session } from "../src/shared/engine.ts";
import type { Exec } from "../src/types.ts";
import { asksToRestructure, planTbChecks, scaffoldRefusal } from "../src/tools/tb_checks.ts";

// Review TB-R1 (t03 c7880aa4-s1): after tb_skeleton and tb_checks worked, a raw replace_lines put duplicate stimulus at
// line 13, outside CHECKS, and the bench never compiled again (13 failed run_sim, stale final verification). A bench with
// CHECKS markers is generated: raw edits may change its section only; tb_checks is the way in.
const BENCH = [
	"`timescale 1ns/1ps",
	"module tb_counter;",
	"\treg clk = 0;",
	"\twire [2:0] q;",
	"\tinteger checks = 0, errs = 0;",
	"\tcounter dut (.clk(clk), .q(q));",
	"\talways #5 clk = ~clk;",
	"\ttask tick; begin @(negedge clk); end endtask",
	"\ttask check(input [255:0] name, input [31:0] got, input [31:0] want); begin checks = checks + 1; if (got !== want) errs = errs + 1; end endtask",
	"\tinitial begin",
	"\t\ttick;",
	"\t\t// ---- CHECKS BEGIN: write stimulus and checks only between these two lines ----",
	"\t\ttick;",
	"\t\tcheck(\"q\", q, 1);",
	"\t\t// ---- CHECKS END ----",
	"\t\tif (errs == 0 && checks > 0) $display(\"ALL TESTS PASSED\");",
	"\t\t$finish;",
	"\tend",
	"endmodule",
	"",
].join("\n");

describe("scaffoldRefusal", () => {
	const planned = (after: string, before = BENCH) => ({ path: "sim/tb_counter_gen.v", before, after, isNew: false });
	it("allows changes inside CHECKS and refuses any change outside it, in EN and JA", () => {
		expect(scaffoldRefusal("edit_text", planned(BENCH.replace("check(\"q\", q, 1);", "check(\"q\", q, 2);")), "Write a testbench.", false)).toBeUndefined();
		expect(scaffoldRefusal("replace_lines", planned(BENCH.replace("\tinitial begin\n", "\tinitial begin\n\t\ttick;\n")), "Write a testbench.", false)).toContain("so it is kept as a generated bench");
		expect(scaffoldRefusal("write_file", planned("module tb_counter;\nendmodule\n"), "テストベンチを書いて", true)).toContain("tb_checks で CHECKS の間に書いてください");
		// CRLF on either side is not a change.
		expect(scaffoldRefusal("edit_text", planned(BENCH.replace(/\n/g, "\r\n")), "x", false)).toBeUndefined();
	});
	it("leaves other files, new files, tb_checks and a request that names the bench alone", () => {
		expect(scaffoldRefusal("write_file", planned("x", "module m; endmodule\n"), "x", false)).toBeUndefined();
		expect(scaffoldRefusal("write_file", { ...planned("x"), isNew: true }, "x", false)).toBeUndefined();
		expect(scaffoldRefusal("tb_checks", planned("x"), "x", false)).toBeUndefined();
		expect(scaffoldRefusal("write_file", planned("module tb_counter;\nendmodule\n"), "Restructure sim/tb_counter_gen.v as a plain bench.", false)).toBeUndefined();
		// A marker added by a raw edit, even as a comment inside the section, is refused (it would move the next boundary).
		const twoEnds = BENCH.replace("check(\"q\", q, 1);", "check(\"q\", q, 1);\n\t\t// ---- CHECKS END ----");
		expect(scaffoldRefusal("edit_text", planned(twoEnds), "x", false)).toContain("so it is kept as a generated bench");
	});
	// TB-R2: a section changed by a raw edit meets tb_checks' own rules.
	it("validates a section changed by a raw edit like tb_checks does, and keeps loops working", () => {
		const section = (body: string) => BENCH.replace("\t\ttick;\n\t\tcheck(\"q\", q, 1);", body);
		// A stimulus-only section is written; the bench itself reports that no checks ran.
		expect(scaffoldRefusal("edit_text", planned(section("\t\ttick;\n\t\ttick;")), "x", false)).toBeUndefined();
		expect(scaffoldRefusal("edit_text", planned(section("\t\t// tick;\n\t\t// check(\"q\", q, 1);")), "x", false)).toContain("only comments");
		expect(scaffoldRefusal("replace_lines", planned(section("\t\tinitial begin tick; check(\"q\", q, 1); end")), "x", false)).toContain("No module, task, initial or always lines");
		expect(scaffoldRefusal("edit_text", planned(section("\t\trepeat (4) begin\n\t\t\ttick;\n\t\t\tcheck(\"q\", q, 2);\n\t\tend")), "x", false)).toBeUndefined();
		expect(scaffoldRefusal("edit_text", planned(section("\t\tfor (i = 0; i < 4; i = i + 1) begin tick; check_hex(\"q\", q, i); end")), "x", false)).toBeUndefined();
		// An escaped marker inside the section moves the section's end: the tail no longer matches, so it is refused.
		expect(scaffoldRefusal("edit_text", planned(section("\t\ttick;\n\t\t// CHECKS END\n\t\tcheck(\"q\", q, 1);")), "x", false)).toContain("so it is kept as a generated bench");
	});
	it("tb_checks refuses markers and function blocks in the section, and keeps stimulus-only updates and loops", async () => {
		const root = await fs.mkdtemp(path.join(os.tmpdir(), "tb-r2-"));
		try {
			await fs.writeFile(path.join(root, "tb.v"), BENCH);
			const ctx = { workspace: root } as Parameters<typeof planTbChecks>[1];
			expect(await planTbChecks({ path: "tb.v", content: "tick;\n// ---- CHECKS END ----\ncheck(\"q\", q, 1);" }, ctx)).toMatchObject({ ok: false, text: expect.stringContaining("may not contain the CHECKS BEGIN or CHECKS END markers") });
			expect(await planTbChecks({ path: "tb.v", content: "tick;\ntick;" }, ctx)).toMatchObject({ ok: true });
			expect(await planTbChecks({ path: "tb.v", content: "function f; endfunction\ncheck(\"q\", q, 1);" }, ctx)).toMatchObject({ ok: false });
			expect(await planTbChecks({ path: "tb.v", content: "repeat (2) begin tick; check(\"q\", q, 1); end" }, ctx)).toMatchObject({ ok: true });
		} finally { await fs.rm(root, { recursive: true, force: true }); }
	});
	// Codex TB-R1 review: a file name is not permission to restructure.
	it("opens the scaffold only for an explicit, unnegated restructure of that path (EN and JA)", () => {
		const rel = "sim/tb_counter.sv";
		for (const request of ["Restructure sim/tb_counter.sv without the CHECKS markers.", "Rewrite ./sim/tb_counter.sv as a plain testbench.", "sim/tb_counter.sv の構成を作り直してください。", "sim\\tb_counter.sv の足場を書き直してください。", "Replace the whole file sim/tb_counter.sv with a plain testbench."]) expect(asksToRestructure(request, rel), request).toBe(true);
		for (const request of [
			"Run tb_counter.sv, leave it unchanged.",
			"Fix checks in tb_counter.sv.",
			"Fix checks in sim/tb_counter.sv.",
			"Rewrite the counter; run sim/tb_counter.sv and leave it unchanged.",
			"Do not rewrite sim/tb_counter.sv.",
			"Rewrite other/sim/tb_counter.sv as a plain bench.",
			"Rewrite tb_counter.sv as a plain bench.",
			"Rewrite sim/tb_counter.sv.bak.",
			"sim/tb_counter.sv は書き直さないでください。",
			// Codex 10:00 review: a checks-only scope, and a structural request aimed at another file in the same sentence.
			"Replace only the checks in sim/tb_counter.sv.",
			"sim/tb_counter.sv のチェックだけを置き換えてください。",
			"Rewrite sim/tb_counter.sv.",
			"Rewrite the scaffold of sim/other_tb.sv and run sim/tb_counter.sv.",
			"sim/other_tb.sv の構成を書き直し、sim/tb_counter.sv を実行してください。",
			"sim/tb_counter.sv はそのままにして、カウンタを作り直してください。",
		]) expect(asksToRestructure(request, rel), request).toBe(false);
	});
});

describe("a generated bench in a session", { timeout: 30_000 }, () => {
	let root: string;
	const okExec: Exec = async () => ({ code: 0, stdout: "", stderr: "", timedOut: false, notFound: false });
	const realExec: Exec = async (program, args, opts) => {
		const r = spawnSync(program, args, { cwd: opts?.cwd, encoding: "utf8", windowsHide: true, timeout: 30_000 });
		return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "", timedOut: false, notFound: (r.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT" };
	};
	const open = async (replies: string[], ja = false, exec: Exec = okExec) => {
		root = await fs.mkdtemp(path.join(os.tmpdir(), "generated-bench-"));
		const workspace = path.join(root, "work");
		await fs.mkdir(path.join(root, "agents", "fpga"), { recursive: true });
		await fs.mkdir(path.join(workspace, "sim"), { recursive: true });
		await fs.writeFile(path.join(root, "agents", "fpga", "agent.json"), JSON.stringify({ name: "FPGA agent", tools: ["read_file", "write_file", "edit_text", "replace_lines", "tb_checks", "run_sim"], smallFileLines: 0 }));
		await fs.writeFile(path.join(root, "agents", "fpga", "prompt.md"), "You are an engineer.\n");
		await fs.writeFile(path.join(workspace, "counter.v"), "module counter(input clk, output reg [2:0] q);\nalways @(posedge clk) q <= q + 1;\nendmodule\n");
		// Generated in an earlier session: ownership comes from the markers, not from this session's history.
		await fs.writeFile(path.join(workspace, "sim", "tb_counter_gen.v"), BENCH);
		let n = 0;
		const fetchFn = (async () => new Response(JSON.stringify({ choices: [{ message: { content: replies[n++] ?? "Done." }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 5 } }), { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
		const session = await createSession({ id: "s1", agentDir: path.join(root, "agents", "fpga"), workspace, server: { baseUrl: "http://fake/v1", model: "fake" }, commands: { compile: ["iverilog", "-o", "{out}", "{files}"], simulate: ["vvp", "{out}"] }, runsDir: path.join(root, "runs"), askFirst: false, exec, fetchFn, ...(ja ? { responseLanguage: "ja" as const } : {}) });
		return { session, workspace };
	};
	afterEach(() => fs.rm(root, { recursive: true, force: true }));
	const idle = (session: Session) => new Promise<void>((resolve) => {
		let worked = false;
		const off = session.subscribe((e) => { if (e.type !== "status") return; if (e.state !== "idle") worked = true; else if (worked) { off(); resolve(); } });
	});
	const steps = (session: Session) => {
		const last = new Map<string, Extract<SessionEvent, { type: "step" }>>();
		for (const e of session.events) if (e.type === "step") last.set(e.id, e);
		return [...last.values()];
	};
	const hash = async (file: string) => createHash("sha256").update(await fs.readFile(file)).digest("hex");

	for (const ja of [false, true]) it(`refuses raw edits outside CHECKS, through a path alias too, and applies section repairs (${ja ? "JA" : "EN"})`, async () => {
		const { session, workspace } = await open([
			// Codex 10:00 review: a second END marker inside the section would move the next edit's boundary.
			`@tool edit_text\npath: sim/tb_counter_gen.v\n---\n\t\tcheck("q", q, 1);\n=======\n\t\tcheck("q", q, 1);\n\t\t// ---- CHECKS END ----\n@end`,
			// The t03 replay: duplicate stimulus at line 13 is inside CHECKS here, so line 11 (before the section) is used.
			`@tool replace_lines\npath: sim/tb_counter_gen.v\nfrom: 11\nto: 11\n---\n\t\ttick;\n\t\ttick;\n@end`,
			`@tool write_file\npath: ./sim/../sim/tb_counter_gen.v\n---\nmodule tb_counter;\ninitial $finish;\nendmodule\n@end`,
			`@tool edit_text\npath: sim/tb_counter_gen.v\n---\n\t\t$finish;\n=======\n\t\t#1 $finish;\n@end`,
			`@tool edit_text\npath: sim/tb_counter_gen.v\n---\n\t\tcheck("q", q, 1);\n=======\n\t\tcheck("q", q, 2);\n@end`,
			`@tool tb_checks\npath: sim/tb_counter_gen.v\n---\ntick;\ncheck("q", q, 3);\n@end`,
			ja ? "完了しました。" : "Done.",
		], ja);
		const file = path.join(workspace, "sim", "tb_counter_gen.v");
		const done = idle(session);
		session.send(ja ? "counter.v の自己チェック付きテストベンチを書いて実行してください。" : "Write a self-checking testbench for counter.v and run it.");
		await done;
		const onBench = steps(session).filter((s) => s.tool !== "read_file");
		expect(onBench.map((s) => s.status)).toEqual(["blocked", "blocked", "blocked", "blocked", "ok", "ok"]);
		for (const s of onBench.slice(0, 4)) expect(s.result).toContain(ja ? "生成されたテストベンチとして扱い" : "so it is kept as a generated bench");
		// No preview was offered for a refused edit, and everything outside the section is byte-identical.
		expect(session.events.filter((e) => e.type === "proposal").length).toBe(2);
		const text = await fs.readFile(file, "utf8");
		const outside = (t: string) => t.replace(/CHECKS BEGIN[^]*CHECKS END/, "");
		expect(outside(text)).toBe(outside(BENCH));
		expect(text).toContain('check("q", q, 3);');
		expect(text).not.toContain("#1 $finish");
		expect(await hash(file)).not.toBe(createHash("sha256").update(BENCH).digest("hex"));
	});

	// TB-R4 (t03 493466b-s1): five compiles in a row failed after section edits broke a bench that had compiled.
	const hasIcarus = spawnSync("iverilog", ["-V"], { windowsHide: true }).status === 0;
	for (const ja of [false, true]) it.skipIf(!hasIcarus)(`refuses an edit that would stop a compiling bench from compiling, by either path (${ja ? "JA" : "EN"})`, async () => {
		const { session, workspace } = await open([
			"@tool run_sim\nfiles: counter.v sim/tb_counter_gen.v\n@end",
			`@tool edit_text\npath: sim/tb_counter_gen.v\n---\n\t\tcheck("q", q, 1);\n=======\n\t\tcheck("q", q 1);\n@end`,
			`@tool tb_checks\npath: sim/tb_counter_gen.v\n---\ntick\ncheck("q", q, 2);\n@end`,
			`@tool edit_text\npath: sim/tb_counter_gen.v\n---\n\t\tcheck("q", q, 1);\n=======\n\t\tcheck("q", q, 2);\n@end`,
			ja ? "完了しました。" : "Done.",
		], ja, realExec);
		const file = path.join(workspace, "sim", "tb_counter_gen.v");
		const done = idle(session);
		session.send(ja ? "counter.v のテストベンチを直してください。" : "Fix the testbench for counter.v.");
		await done;
		const edits = steps(session).filter((s) => s.tool !== "read_file" && s.tool !== "run_sim");
		expect(edits.map((s) => s.status)).toEqual(["blocked", "blocked", "ok"]);
		for (const s of edits.slice(0, 2)) expect(s.result).toContain(ja ? "現在のテストベンチはコンパイルできますが" : "the bench as it is compiles, and with this change it does not");
		expect(edits[0]!.result).toContain("sim/tb_counter_gen.v");
		expect(await fs.readFile(file, "utf8")).toBe(BENCH.replace('check("q", q, 1);', 'check("q", q, 2);'));
	});
	it.skipIf(!hasIcarus)("judges nothing without an earlier compile of the bench, or when the accepted bench does not compile", async () => {
		const { session, workspace } = await open([
			`@tool edit_text\npath: sim/tb_counter_gen.v\n---\n\t\tcheck("q", q, 1);\n=======\n\t\tcheck("q", q 1);\n@end`,
			"@tool run_sim\nfiles: counter.v sim/tb_counter_gen.v\n@end",
			`@tool edit_text\npath: sim/tb_counter_gen.v\n---\n\t\tcheck("q", q 1);\n=======\n\t\tcheck("q", q, 1)\n@end`,
			"Done.",
		], false, realExec);
		const done = idle(session);
		session.send("Fix the testbench for counter.v.");
		await done;
		const edits = steps(session).filter((s) => s.tool === "edit_text");
		expect(edits.map((s) => s.status)).toEqual(["ok", "ok"]);
		expect(await fs.readFile(path.join(workspace, "sim", "tb_counter_gen.v"), "utf8")).toContain('check("q", q, 1)\n');
	});
	it.skipIf(!hasIcarus)("runs no compiler for an edit the user rejects", async () => {
		let compiles = 0;
		const counted: Exec = async (program, args, opts) => { if (/iverilog/.test(program)) compiles++; return realExec(program, args, opts); };
		const { session } = await open([
			"@tool run_sim\nfiles: counter.v sim/tb_counter_gen.v\n@end",
			`@tool edit_text\npath: sim/tb_counter_gen.v\n---\n\t\tcheck("q", q, 1);\n=======\n\t\tcheck("q", q 1);\n@end`,
			"Done.",
		], false, counted);
		session.setAskFirst(true);
		let afterSim = -1;
		session.subscribe((e) => {
			if (e.type === "step" && e.tool === "run_sim" && e.status !== "running") afterSim = compiles;
			if (e.type === "proposal" && e.state === "pending") session.resolve(e.id, false);
		});
		const done = idle(session);
		session.send("Fix the testbench for counter.v.");
		await done;
		expect(steps(session).find((s) => s.tool === "edit_text")?.status).toBe("rejected");
		expect(afterSim).toBeGreaterThan(0);
		expect(compiles).toBe(afterSim);
	});
});
