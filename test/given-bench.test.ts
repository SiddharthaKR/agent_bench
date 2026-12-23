import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createSession } from "../src/session.ts";
import type { SessionEvent } from "../src/shared/api.ts";
import type { Session } from "../src/shared/engine.ts";
import type { Exec } from "../src/types.ts";
import { asksOnlyForTestbench, asksToChangeTestbench } from "../src/tools/edit_policy.ts";

// Codex CR-12 (c6d8-s2 t05): on "find the cause, fix it, and show with a simulation", the model replaced the project's
// own bench three times after its RTL edit failed it. A testbench that was in the project before the session is the
// judge unless the request asks to change it; new cases go in a new file.
describe("asksToChangeTestbench", () => {
	it("is true when a testbench is what the request writes or changes (EN and JA)", () => {
		for (const request of [
			"Write a self-checking testbench for boards/ip/dff/dff.v and run it.",
			"Fix the testbench.",
			"Please update the existing tb so it covers reset.",
			"Add a check for LATCH_VALUE = 8 to the testbench.",
			"The testbench needs to be fixed: its clock never toggles.",
			"テストベンチを作成して実行してください。",
			"テストベンチに 8 のケースを追加してください。",
			"Create dut, simulate, add checks.",
			"Write tests for the FIFO full flag.",
			"チェックを追加してください。",
		]) expect(asksToChangeTestbench(request), request).toBe(true);
		expect(asksToChangeTestbench("Extend tb_counter.sv with the wrap case.", ["tb_counter.sv"])).toBe(true);
		expect(asksToChangeTestbench("tb_counter.sv を修正して", ["tb_counter.sv"])).toBe(true);
		// Codex review 8: a bench named as the target still counts next to a rule that keeps the other benches.
		expect(asksToChangeTestbench("Do not change the other benches; fix tb_counter.sv.", ["tb_counter.sv"])).toBe(true);
	});
	it("is false for a design fix, a simulation, a bench named as the judge, or a negated change (EN and JA)", () => {
		for (const request of [
			"The binary latch counter never asserts latched when LATCH_VALUE is 8 or 16: the counter wraps to 0 instead. Find the cause, fix it, and show with a simulation that it works.",
			"Fix the design so the testbench passes.",
			"Run tb_counter.sv and fix the counter until it passes.",
			"Fix the counter. Do not change the testbench.",
			"Add an enable input to the counter and run the benchmarks.",
			"カウンタが 8 で止まらない原因を見つけて修正し、シミュレーションで確認してください。",
			"テストベンチが通るようにデザインを修正してください。",
			"デザインを直してください。テストベンチは変更しないでください。",
			// Codex review 8 (CR-12): an instruction to keep the bench, or to put new tests in another file, wins over
			// generic authoring words such as "add tests".
			"Do not change the testbench. Add tests in a separate file.",
			"テストベンチを変更しないでください。別ファイルにテストを追加してください。",
			"Add tests in a separate file.",
			"Keep the testbench unchanged and write new checks in a new file.",
			"新しいファイルにチェックを追加してください。",
		]) expect(asksToChangeTestbench(request, ["tb_counter.sv"]), request).toBe(false);
	});
});

describe("an existing testbench on a design repair (session)", { timeout: 30_000 }, () => {
	let root: string;
	const okExec: Exec = async () => ({ code: 0, stdout: "", stderr: "", timedOut: false, notFound: false });
	const bench = "module tb_counter;\nreg clk = 0;\ninitial begin\n  #10 $display(\"PASS\");\n  $finish;\nend\nendmodule\n";
	const open = async (replies: string[], ja = false) => {
		root = await fs.mkdtemp(path.join(os.tmpdir(), "given-bench-"));
		const workspace = path.join(root, "work");
		await fs.mkdir(path.join(root, "agents", "fpga"), { recursive: true });
		await fs.mkdir(path.join(workspace, "sim"), { recursive: true });
		await fs.writeFile(path.join(root, "agents", "fpga", "agent.json"), JSON.stringify({ name: "FPGA agent", tools: ["read_file", "write_file", "edit_text", "replace_lines", "tb_checks"], smallFileLines: 0 }));
		await fs.writeFile(path.join(root, "agents", "fpga", "prompt.md"), "You are an engineer.\n");
		await fs.writeFile(path.join(workspace, "counter.v"), "module counter(input clk, output reg [2:0] q);\nalways @(posedge clk) q <= q + 1;\nendmodule\n");
		await fs.writeFile(path.join(workspace, "sim", "tb_counter.sv"), bench);
		let n = 0;
		const fetchFn = (async () => new Response(JSON.stringify({ choices: [{ message: { content: replies[n++] ?? "Done." }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 5 } }), { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
		const session = await createSession({ id: "s1", agentDir: path.join(root, "agents", "fpga"), workspace, server: { baseUrl: "http://fake/v1", model: "fake" }, commands: { compile: ["iverilog", "-o", "{out}", "{files}"], simulate: ["vvp", "{out}"] }, runsDir: path.join(root, "runs"), askFirst: false, exec: okExec, fetchFn, ...(ja ? { responseLanguage: "ja" as const } : {}) });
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
	const edits = [
		`@tool write_file\npath: sim/tb_counter.sv\n---\nmodule tb_counter;\nendmodule\n@end`,
		`@tool edit_text\npath: sim/tb_counter.sv\n---\n#10 $display("PASS");\n=======\n#20 $display("PASS");\n@end`,
		`@tool replace_lines\npath: sim/tb_counter.sv\nfrom: 4\nto: 4\n---\n  #20 $display("PASS");\n@end`,
		`@tool tb_checks\npath: sim/tb_counter.sv\n---\ntick;\n@end`,
		`@tool write_file\npath: sim/tb_counter_cases.sv\n---\nmodule tb_counter_cases;\ninitial $finish;\nendmodule\n@end`,
		`@tool write_file\npath: sim/tb_counter_cases.sv\n---\nmodule tb_counter_cases;\ninitial begin $display("PASS"); $finish; end\nendmodule\n@end`,
	];
	const repair = "The counter never reaches 8. Find the cause, fix it, and show with a simulation that it works.";

	const separate = { en: "Do not change the testbench. Add tests in a separate file.", ja: "テストベンチを変更しないでください。別ファイルにテストを追加してください。" };
	const requests = { en: [repair, separate.en], ja: ["カウンタが 8 に届きません。原因を見つけて修正し、シミュレーションで動作を示してください。", separate.ja] };
	for (const ja of [false, true]) for (const request of requests[ja ? "ja" : "en"]) it(`keeps the project's bench unchanged through every edit tool and allows a new bench file (${ja ? "JA" : "EN"}: ${request.slice(0, 30)})`, async () => {
		const { session, workspace } = await open([...edits, ja ? "完了しました。" : "Done."], ja);
		const before = await hash(path.join(workspace, "sim", "tb_counter.sv"));
		const done = idle(session);
		session.send(request);
		await done;
		expect(await hash(path.join(workspace, "sim", "tb_counter.sv"))).toBe(before);
		const all = steps(session);
		const onBench = all.filter((s) => s.target === "sim/tb_counter.sv" && s.tool !== "read_file");
		expect(onBench.map((s) => s.tool)).toEqual(["write_file", "edit_text", "replace_lines", "tb_checks"]);
		for (const s of onBench) {
			expect(s.status).toBe("blocked");
			expect(s.result).toContain(ja ? "sim/tb_counter.sv はプロジェクトに既にあるテストベンチ" : "sim/tb_counter.sv is the project's existing testbench, and the request does not ask to change it, so nothing was written.");
			expect(s.result).toContain("tb_counter_cases.sv");
		}
		// No preview was offered for the given bench by any tool.
		expect(session.events.some((e) => e.type === "proposal" && e.path === "sim/tb_counter.sv")).toBe(false);
		// A new bench file, and the session's own file afterwards, are written.
		expect(all.filter((s) => s.target === "sim/tb_counter_cases.sv").map((s) => s.status)).toEqual(["ok", "ok"]);
		expect(await fs.readFile(path.join(workspace, "sim", "tb_counter_cases.sv"), "utf8")).toContain('$display("PASS")');
	});

	it("lets a request that asks to change the testbench change it", async () => {
		const { session, workspace } = await open([edits[1]!, "Done."]);
		const done = idle(session);
		session.send("Add a slower check to the testbench sim/tb_counter.sv.");
		await done;
		expect(steps(session).find((s) => s.target === "sim/tb_counter.sv")?.status).toBe("ok");
		expect(await fs.readFile(path.join(workspace, "sim", "tb_counter.sv"), "utf8")).toContain("#20 $display");
	});
});

// RFSoC board c6d8-s2 t03: asked only to write and run a testbench, the model rewrote the design under test as a 1-bit
// register after its bench failed to compile, so the bench then "passed" against a different design.
describe("asksOnlyForTestbench", () => {
	it("is true when a testbench is the only thing the request writes (EN and JA)", () => {
		for (const request of [
			"Write a self-checking testbench for boards/ip/dff_en_reset_vector_1.0/dff_en_reset_vector.v and run it.",
			"Create a testbench for the counter and simulate it.",
			"Fix the testbench.",
			"rtl/counter.v のセルフチェック テストベンチを作成して実行してください。",
			"カウンタのテストベンチを書いて、シミュレーションしてください。",
		]) expect(asksOnlyForTestbench(request), request).toBe(true);
	});
	it("is false when the request also asks to change the design, or asks for no testbench (EN and JA)", () => {
		for (const request of [
			"Write a testbench for the counter and fix any bug it finds.",
			"Fix the design so the testbench passes.",
			"Add an enable input to the counter, then write a testbench for it.",
			"The counter wraps at 8. Write a testbench that shows it, then correct the RTL.",
			"Explain the counter.",
			"テストベンチを作成し、見つかった不具合を修正してください。",
			"カウンタを修正してください。",
		]) expect(asksOnlyForTestbench(request), request).toBe(false);
	});
});

describe("the design under test on a testbench-only request (session)", { timeout: 30_000 }, () => {
	let root: string;
	const okExec: Exec = async () => ({ code: 0, stdout: "", stderr: "", timedOut: false, notFound: false });
	const design = "module counter(input clk, output reg [2:0] q);\nalways @(posedge clk) q <= q + 1;\nendmodule\n";
	afterEach(() => fs.rm(root, { recursive: true, force: true }));
	const open = async (replies: string[], ja: boolean) => {
		root = await fs.mkdtemp(path.join(os.tmpdir(), "dut-kept-"));
		const workspace = path.join(root, "work");
		await fs.mkdir(path.join(root, "agents", "fpga"), { recursive: true });
		await fs.mkdir(path.join(workspace, "rtl"), { recursive: true });
		await fs.writeFile(path.join(root, "agents", "fpga", "agent.json"), JSON.stringify({ name: "FPGA agent", tools: ["read_file", "write_file", "edit_text", "replace_lines"], smallFileLines: 0 }));
		await fs.writeFile(path.join(root, "agents", "fpga", "prompt.md"), "You are an engineer.\n");
		await fs.writeFile(path.join(workspace, "rtl", "counter.v"), design);
		let n = 0;
		const fetchFn = (async () => new Response(JSON.stringify({ choices: [{ message: { content: replies[n++] ?? "Done." }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 5 } }), { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
		const session = await createSession({ id: "s1", agentDir: path.join(root, "agents", "fpga"), workspace, server: { baseUrl: "http://fake/v1", model: "fake" }, commands: { compile: ["iverilog", "-o", "{out}", "{files}"], simulate: ["vvp", "{out}"] }, runsDir: path.join(root, "runs"), askFirst: false, exec: okExec, fetchFn, ...(ja ? { responseLanguage: "ja" as const } : {}) });
		return { session, workspace };
	};
	const idle = (session: Session) => new Promise<void>((resolve) => {
		let worked = false;
		const off = session.subscribe((e) => { if (e.type !== "status") return; if (e.state !== "idle") worked = true; else if (worked) { off(); resolve(); } });
	});
	const steps = (session: Session) => {
		const last = new Map<string, Extract<SessionEvent, { type: "step" }>>();
		for (const e of session.events) if (e.type === "step") last.set(e.id, e);
		return [...last.values()];
	};
	const replies = [
		`@tool write_file\npath: rtl/counter.v\n---\nmodule counter(input clk, output reg q);\nendmodule\n@end`,
		`@tool edit_text\npath: rtl/counter.v\n---\nreg [2:0] q\n=======\nreg q\n@end`,
		`@tool write_file\npath: tb_counter.v\n---\nmodule tb_counter;\ninitial begin $display("PASS"); $finish; end\nendmodule\n@end`,
	];
	for (const ja of [false, true]) it(`keeps the design unchanged and writes the new bench (${ja ? "JA" : "EN"})`, async () => {
		const { session, workspace } = await open([...replies, ja ? "完了しました。" : "Done."], ja);
		const done = idle(session);
		session.send(ja ? "rtl/counter.v のセルフチェック テストベンチを作成して実行してください。" : "Write a self-checking testbench for rtl/counter.v and run it.");
		await done;
		expect(await fs.readFile(path.join(workspace, "rtl", "counter.v"), "utf8")).toBe(design);
		const all = steps(session);
		const onDesign = all.filter((s) => s.target === "rtl/counter.v" && s.tool !== "read_file");
		expect(onDesign.map((s) => [s.tool, s.status])).toEqual([["write_file", "blocked"], ["edit_text", "blocked"]]);
		for (const s of onDesign) expect(s.result).toContain(ja ? "rtl/counter.v はテストベンチが確かめるデザインで" : "rtl/counter.v is the design the testbench checks, and the request asks only for a testbench, so the design was not changed.");
		expect(all.find((s) => s.target === "tb_counter.v")?.status).toBe("ok");
	});

	it("lets a request that also asks for a design fix change the design", async () => {
		const { session, workspace } = await open([replies[1]!, "Done."], false);
		const done = idle(session);
		session.send("Write a testbench for rtl/counter.v and fix any bug it finds.");
		await done;
		expect(steps(session).find((s) => s.target === "rtl/counter.v")?.status).toBe("ok");
		expect(await fs.readFile(path.join(workspace, "rtl", "counter.v"), "utf8")).toContain("reg q");
	});
});
