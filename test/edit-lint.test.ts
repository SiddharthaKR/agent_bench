import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { compileAfterEdit } from "../src/tools/edit_compile.ts";
import { detectEngine, editLintFindings, parseVerilator } from "../src/tools/edit_lint.ts";
import { realExec } from "../src/tools/index.ts";
import type { Exec, ExecResult } from "../src/types.ts";

const repo = path.resolve(import.meta.dirname, "..");
const replay = path.join(repo, "evals", "d3", "replay");
const LINT = ["verilator", "--lint-only", "-Wall", "{files}"];
const ICARUS = [path.join("C:", "iverilog", "bin", "iverilog.exe"), "iverilog"].find((c) => (path.isAbsolute(c) ? existsSync(c) : spawnSync(c, ["-V"]).status === 0));
const engine = await detectEngine(realExec, repo);
const withVerilator = engine.engine === "builtin" ? it.skip : it;
const withIcarus = ICARUS ? it : it.skip;
const read = (name: string) => readFile(path.join(replay, name), "utf8");
const lint = (before: string | undefined, after: string, rel = "rtl/sync_fifo.sv") => editLintFindings({ workspace: repo, rel, before, after, exec: realExec, lintCommand: LINT });

describe("parseVerilator", () => {
	it("reads warnings and errors with a signal name", () => {
		const out = "%Warning-UNDRIVEN: a.sv:5:12: Signal is not driven: 'rd_data'\n%Error: a.sv:9:1: syntax error, unexpected X";
		const parsed = parseVerilator(out);
		expect(parsed.map((d) => [d.kind, d.code, d.line, d.signal])).toEqual([["Warning", "UNDRIVEN", 5, "rd_data"], ["Error", "", 9, "syntax error, unexpected X"]]);
	});
});

describe("editLintFindings on real replay revisions", () => {
	withVerilator("flags the output that d2-4-r3 left undriven", async () => {
		const result = await lint(await read("d2-4-r3-before.sv"), await read("d2-4-r3-after.sv"));
		expect(result.findings.length).toBeGreaterThan(0);
		expect(result.findings.length).toBeLessThanOrEqual(3);
		expect(result.text).toMatch(/Lint: rtl\/sync_fifo\.sv:\d+: %Warning-UNDRIVEN: .*rd_data/);
		expect(result.text).toMatch(/\n    \d+\| /);
	}, 60_000);

	withVerilator("reports nothing new for the correct d2-3-r3 refactor and for an unchanged file", async () => {
		const good = await read("d2-3-r3-after.sv");
		const fixture = await readFile(path.join(repo, "test/fixtures/projects/fifo-active-srcset/hw/rtl/sync_fifo.sv"), "utf8");
		expect((await lint(await read("d2-3-r3-before.sv"), good)).findings).toEqual([]);
		expect((await lint(fixture, fixture)).findings).toEqual([]);
		expect((await lint(undefined, fixture)).findings).toEqual([]);
	}, 60_000);

	withVerilator("does not report a warning that exists before and after", async () => {
		const before = "module m(input logic clk, output logic [3:0] y, output logic z);\n  always_ff @(posedge clk) y <= y + 1;\nendmodule\n";
		const after = before.replace("y + 1", "y + 2");
		expect((await lint(before, after, "m.sv")).findings).toEqual([]);
		expect((await lint(before, before + "// edit\n", "m.sv")).findings).toEqual([]);
	}, 60_000);

	withVerilator("reports a width problem the edit introduces", async () => {
		const before = "module m(input logic [3:0] a, output logic [3:0] y);\n  assign y = a;\nendmodule\n";
		const after = "module m(input logic [3:0] a, output logic [3:0] y);\n  assign y = a + 8'd1;\nendmodule\n";
		const result = await lint(before, after, "m.sv");
		expect(result.text).toMatch(/Lint: m\.sv:2: %Warning-WIDTH(?:EXPAND|TRUNC)?:/);
		expect(result.text).toContain("    2|   assign y = a + 8'd1;");
	}, 60_000);

	withVerilator("sweeps every replay pair without crashing and records what fires", async () => {
		const names = (await readdir(replay)).filter((n) => n.endsWith("-before.sv")).map((n) => n.replace("-before.sv", ""));
		const fired: Record<string, number> = {};
		for (const name of names) fired[name] = (await lint(await read(`${name}-before.sv`), await read(`${name}-after.sv`))).findings.length;
		expect(fired["d2-4-r3"]).toBeGreaterThan(0);
		expect(fired["d2-3-r3"]).toBe(0);
		// An unchanged file never fires.
		expect((await lint(await read("d2-5-r1-before.sv"), await read("d2-5-r1-before.sv"))).findings).toEqual([]);
		console.log("edit-lint replay findings", JSON.stringify(fired));
	}, 300_000);
});

describe("editLintFindings fallbacks", () => {
	it("says coverage is limited when no Verilator exists", async () => {
		const none: Exec = async () => ({ code: -1, stdout: "", stderr: "", timedOut: false, notFound: true });
		const r = await editLintFindings({ workspace: repo, rel: "a.sv", before: "module a(output y); assign y=1; endmodule", after: "module a(output y); endmodule", exec: none });
		expect(r.engine).toBe("builtin");
		expect(r.text).toMatch(/limited coverage/);
		expect(r.text).not.toMatch(/clean\.?$/);
	});
});

describe("compileAfterEdit keeps actionable hints on a pass", () => {
	let root: string;
	beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), "edit-lint-compile-")); });
	afterEach(async () => { await rm(root, { recursive: true, force: true }); });
	const ok: ExecResult = { code: 0, stdout: "", stderr: "", timedOut: false, notFound: false };

	it("shows the multi-driver hint once, without a bare warning count", async () => {
		await mkdir(path.join(root, "rtl"), { recursive: true });
		await writeFile(path.join(root, "rtl", "m.sv"), "module m(input logic a, input logic b, output logic y);\n  always @* y = a;\n  always @* y = b;\nendmodule\n");
		const exec: Exec = async () => ({ ...ok, stderr: "rtl/m.sv:1: warning: something odd" });
		const result = await compileAfterEdit("write_file", { path: "rtl/m.sv" }, false, { workspace: root, exec, commands: { compile: ["iverilog", "-o", "{out}", "{files}"], simulate: [] } } as never);
		expect(result?.status).toBe("passed");
		const hints = result!.text.split("\n").filter((l) => l.startsWith("Hint:"));
		expect(hints.length).toBe(1);
		expect(hints[0]).toMatch(/m\.sv:\d+:/);
		expect(result!.text).not.toMatch(/warning lines/);
	});

	it("keeps a plain pass plain", async () => {
		await mkdir(path.join(root, "rtl"), { recursive: true });
		await writeFile(path.join(root, "rtl", "m.sv"), "module m(input logic a, output logic y);\n  assign y = a;\nendmodule\n");
		const exec: Exec = async () => ok;
		const result = await compileAfterEdit("write_file", { path: "rtl/m.sv" }, false, { workspace: root, exec, commands: { compile: ["iverilog", "-o", "{out}", "{files}"], simulate: [] } } as never);
		expect(result?.text.split("\n")).toEqual(["Compile: PASS (elaborated rtl/m.sv)"]);
	});
});
