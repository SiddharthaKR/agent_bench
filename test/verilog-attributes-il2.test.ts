// IL2: Verilog attributes `(* ... *)` in a port list (Vivado's interface notes) made four readers fail: the bench header
// reader, the project map, project facts and cloud redaction. One shared helper blanks attributes and keeps positions.
// Synthetic module only.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { blankAttributes } from "../src/verilog-attributes.ts";
import { designHeaders } from "../src/tools/interface.ts";
import { buildRepoMap, clearRepoMapCache } from "../src/repo-map.ts";
import { collectProjectFacts } from "../src/fpga/project-facts.ts";
import { collectRedactionTerms } from "../src/cloud/redact.ts";
import { tbSkeleton } from "../src/tools/tb_skeleton.ts";
import type { ToolContext } from "../src/types.ts";

const WIDGET = `// a filter stage
(* keep_hierarchy = "yes" *)
module widget #(parameter W = 8) (
    (* X_INTERFACE_INFO = "vendor:signal:clock:1.0 clk CLK" *)
    (* X_INTERFACE_PARAMETER = "ASSOCIATED_BUSIF s_axis:m_axis, ASSOCIATED_RESET rst_n" *)
    input  wire         clk,
    (* note = "has *) and , and )" *) input wire rst_n,
    input  wire [W-1:0] s_axis_tdata,
    output reg  [W-1:0] m_axis_tdata
);
  (* mark_debug = "true" *) reg [W-1:0] held;
  // (* in a comment *) and "(* in a string *)"
  always @(*) held = s_axis_tdata;
  always @( * ) begin end
  always @ (*) begin end
  always @(posedge clk) m_axis_tdata <= rst_n ? held : {W{1'b0}};
endmodule
`;
const PORTS = ["clk", "rst_n", "s_axis_tdata", "m_axis_tdata"];

describe("IL2 blankAttributes", () => {
	it("blanks attributes, keeps length and line breaks, and leaves @(*) and comments and strings alone", () => {
		const out = blankAttributes(WIDGET);
		expect(out.length).toBe(WIDGET.length);
		expect(out.split("\n").length).toBe(WIDGET.split("\n").length);
		expect(out).not.toMatch(/keep_hierarchy|X_INTERFACE|mark_debug|has \*\)/);
		for (const kept of ["@(*)", "@( * )", "@ (*)", "// (* in a comment *)", '"(* in a string *)"', "input wire rst_n"]) expect(out).toContain(kept);
		expect(blankAttributes("assign y = a (* b;")).toBe("assign y = a (* b;");
	});
});

describe("IL2 readers", () => {
	let root: string;
	beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), "il2-")); await writeFile(path.join(root, "widget.v"), WIDGET); });
	afterEach(async () => { clearRepoMapCache(); await rm(root, { recursive: true, force: true }); });

	it("the bench header reader reads every port", () => {
		expect(designHeaders(WIDGET)?.[0]?.ports.map((p) => p.name)).toEqual(PORTS);
	});
	it("the project map lists the real port names", async () => {
		const map = await buildRepoMap(root);
		expect(map.text).toContain(`widget(${PORTS.join(", ")})`);
		expect(map.text).not.toContain("X_INTERFACE");
	});
	it("project facts and redaction read the ports, not attribute names", async () => {
		const facts = await collectProjectFacts(root);
		expect(facts.modules.find((m) => m.name === "widget")?.ports).toEqual(PORTS);
		const terms = await collectRedactionTerms(root);
		for (const port of PORTS) expect(terms.signals).toContain(port);
		expect(terms.signals).not.toContain("X_INTERFACE_INFO");
		expect(terms.signals).not.toContain("keep_hierarchy");
	});
	it("tb_skeleton says a named module's header cannot be read instead of asking for the name, in English and Japanese", async () => {
		const ctx = { workspace: root, commands: { compile: [], simulate: [] } } as unknown as ToolContext;
		await writeFile(path.join(root, "odd.v"), "module odd (input wire a, input wire b c);\nendmodule\nmodule other (input wire x);\nendmodule\n");
		const named = await tbSkeleton.run({ design: "odd.v", module: "odd" }, ctx);
		expect(named.ok).toBe(false);
		expect(named.text).toBe("Could not read the port list of module odd in odd.v, so no bench was written. Check its header, or write the bench by hand.");
		const ja = await tbSkeleton.run({ design: "odd.v", module: "odd" }, { ...ctx, ja: true });
		expect(ja.text).toBe("odd.v のモジュール odd のポート一覧を読めなかったため、テストベンチは書いていません。ヘッダーを確認するか、テストベンチを手で書いてください。");
		const missing = await tbSkeleton.run({ design: "widget.v", module: "gadget" }, ctx);
		expect(missing.text).toBe("widget.v has no module named gadget. Modules there: widget.");
		const ok = await tbSkeleton.run({ design: "widget.v", module: "widget" }, ctx);
		expect(ok.ok).toBe(true);
	});
});
