import { spawnSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createSession } from "../src/session.ts";
import type { SessionEvent } from "../src/shared/api.ts";
import type { Exec } from "../src/types.ts";

// t05 cd49f011-s1: before any compile in the session, replace_lines on line 47 removed counter's direction
// ("Port counter (3) of module binary_latch_counter has no direction declaration"); five more line edits never
// compiled again and the round ended on a compile error.
const COUNTER = [
	"module binary_latch_counter(", "clk,", "resetn,", "counter,", "latched", ");", "",
	"parameter  LATCH_VALUE = 2**17-1;", "parameter  COUNTER_WIDTH = $clog2(LATCH_VALUE);", "",
	"input  clk;", "input  resetn;", "output reg [COUNTER_WIDTH-1:0] counter;", "output reg latched;", "",
	"always @ (posedge clk)", "begin", "    if (!resetn) begin counter <= 0; latched <= 1'b0; end",
	"    else if ($unsigned(counter) == LATCH_VALUE) latched <= 1'b1;", "    else counter <= counter + 1;", "end", "", "endmodule", "",
].join("\n");
const TOP = "module top(input clk, input resetn, output l);\nwire [16:0] c;\nbinary_latch_counter u (.clk(clk), .resetn(resetn), .counter(c), .latched(l));\nendmodule\n";
const hasIcarus = spawnSync("iverilog", ["-V"], { windowsHide: true }).status === 0;
const replace = (file: string, from: number, text: string, to = from) => `@tool replace_lines\npath: ${file}\nfrom: ${from}\nto: ${to}\n---\n${text}\n@end`;

describe.skipIf(!hasIcarus)("a design file that compiles stays compiling", { timeout: 60_000 }, () => {
	let root: string;
	afterEach(() => fs.rm(root, { recursive: true, force: true }));
	const exec: Exec = async (program, args, opts) => {
		const r = spawnSync(program, args, { cwd: opts?.cwd, encoding: "utf8", windowsHide: true, timeout: 30_000 });
		return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "", timedOut: false, notFound: (r.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT" };
	};
	const run = async (replies: string[], ja = false, tools = ["read_file", "replace_lines", "edit_text", "run_sim"]) => {
		root = await fs.mkdtemp(path.join(os.tmpdir(), "design-guard-"));
		const workspace = path.join(root, "work");
		await fs.mkdir(path.join(root, "agents", "fpga"), { recursive: true });
		await fs.mkdir(workspace, { recursive: true });
		await fs.writeFile(path.join(root, "agents", "fpga", "agent.json"), JSON.stringify({ name: "FPGA agent", tools, smallFileLines: 0 }));
		await fs.writeFile(path.join(root, "agents", "fpga", "prompt.md"), "You are an engineer.\n");
		await fs.writeFile(path.join(workspace, "binary_latch_counter.sv"), COUNTER);
		await fs.writeFile(path.join(workspace, "top.v"), TOP);
		let n = 0;
		const fetchFn = (async () => new Response(JSON.stringify({ choices: [{ message: { content: replies[n++] ?? (ja ? "完了しました。" : "Done.") }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 5 } }), { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
		const session = await createSession({ id: "s1", agentDir: path.join(root, "agents", "fpga"), workspace, server: { baseUrl: "http://fake/v1", model: "fake" }, commands: { compile: ["iverilog", "-g2012", "-o", "{out}", "{files}"], simulate: ["vvp", "{out}"] }, runsDir: path.join(root, "runs"), askFirst: false, exec, fetchFn, ...(ja ? { responseLanguage: "ja" as const } : {}) });
		const done = new Promise<void>((resolve) => { let worked = false; const off = session.subscribe((e) => { if (e.type !== "status") return; if (e.state !== "idle") worked = true; else if (worked) { off(); resolve(); } }); });
		session.send(ja ? "binary_latch_counter.sv のバグを直してください。" : "Fix the bug in binary_latch_counter.sv.");
		await done;
		const last = new Map<string, Extract<SessionEvent, { type: "step" }>>();
		for (const e of session.events) if (e.type === "step") last.set(e.id, e);
		return { edits: [...last.values()].filter((s) => s.tool === "replace_lines" || s.tool === "edit_text"), workspace };
	};

	for (const ja of [false, true]) it(`refuses the t05 port break before any compile, then applies a fix that compiles (${ja ? "JA" : "EN"})`, async () => {
		const { edits, workspace } = await run([
			replace("binary_latch_counter.sv", 13, "reg [COUNTER_WIDTH-1:0] counter;"),
			replace("binary_latch_counter.sv", 19, "    else if ($unsigned(counter) == LATCH_VALUE - 1) latched <= 1'b1;"),
		], ja);
		expect(edits.map((s) => s.status)).toEqual(["blocked", "ok"]);
		expect(edits[0]!.result).toContain(ja ? "現在のファイルはコンパイルできますが" : "the file as it is compiles, and with this change it does not");
		expect(edits[0]!.result).toContain("no direction declaration");
		const text = await fs.readFile(path.join(workspace, "binary_latch_counter.sv"), "utf8");
		expect(text).toContain("output reg [COUNTER_WIDTH-1:0] counter;");
		expect(text).toContain("LATCH_VALUE - 1");
	});
	it("judges nothing for a file that needs other modules, passes an interface change, and needs compile permission", async () => {
		// top.v does not compile alone (its submodule is elsewhere): inconclusive, so even a broken edit is written.
		const { edits } = await run([
			replace("top.v", 2, "wire [16:0] c"),
			// A port rename in two steps: the first alone does not compile, so it is refused with the one-edit advice;
			// the same rename as one edit over the range applies (top.v, which uses the old name, is not compiled here).
			replace("binary_latch_counter.sv", 4, "count,"),
			replace("binary_latch_counter.sv", 4, COUNTER.split("\n").slice(3, 21).join("\n").replace(/\bcounter\b/g, "count"), 21),
		]);
		expect(edits.map((s) => s.status)).toEqual(["ok", "blocked", "ok"]);
		expect(edits[1]!.result).toContain("make the whole change in one edit over the full range");
		// Without compile or run_sim the compiler is never run for an edit.
		const without = await run([replace("binary_latch_counter.sv", 13, "reg [COUNTER_WIDTH-1:0] counter;")], false, ["read_file", "replace_lines"]);
		expect(without.edits.map((s) => s.status)).toEqual(["ok"]);
	});
});
