import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { collectProjectFacts } from "../src/fpga/project-facts.ts";
import { generateInspectTcl, mergeVivadoFacts, parseInspectOutput, runVivadoStage } from "../src/fpga/project-facts-vivado.ts";
import { findVivado } from "../src/fpga/vivado-loop.ts";

const fixtures = path.resolve(import.meta.dirname, "fixtures", "projects");
const dirs: string[] = [];
async function tmp(): Promise<string> {
	const d = await mkdtemp(path.join(os.tmpdir(), "pf-vivado-"));
	dirs.push(d);
	return d;
}
afterEach(async () => { while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true }); });

const CAPTURED = `
****** Vivado v2025.2 (64-bit)
INFO: [Project 1-313] Project file moved from 'C:/work/demo' since last save.
AB_PART xc7a35tcpg236-1
AB_TOP top
AB_ORDER sources_1 C:/p/rtl/blinker.v
AB_ORDER sources_1 C:/p/rtl/top.v
AB_ORDER sim_1 C:/p/sim/tb_top.v
AB_IP clk_wiz_0 locked=0 upgrade=
AB_IP fifo_0 locked=1 upgrade=13.2
AB_FILE C:/p/constraints/top.xdc
AB_DONE
`;

describe("read-only Vivado inspection Tcl", () => {
	const tcl = generateInspectTcl("C:/work/demo/demo.xpr");

	it("opens the project read-only and asks for compile order, IP status and files", () => {
		expect(tcl).toMatch(/open_project -read_only \{C:\/work\/demo\/demo\.xpr\}/);
		expect(tcl).toContain("report_compile_order");
		expect(tcl).toContain("get_ips");
		expect(tcl).toContain("get_files");
		expect(tcl).toContain("close_project");
  expect(tcl.indexOf('puts "AB_DONE"')).toBeGreaterThan(tcl.indexOf("close_project"));
  expect(tcl).not.toContain("catch {report_compile_order");
	});

	it("contains no command that saves or writes", () => {
		const forbidden = /\b(save_project_as|save_project|write_\w+|export_\w+|upgrade_ip|reset_\w+|set_property|create_\w+|add_files|remove_files|import_\w+|launch_runs|file\s+(delete|copy|rename|mkdir)|exec)\b/;
		expect(tcl.split("\n").filter((l) => !l.trim().startsWith("#")).filter((l) => forbidden.test(l))).toEqual([]);
	});
});

describe("Vivado output parsing", () => {
	it("parses captured text into facts", () => {
		const v = parseInspectOutput(CAPTURED);
		expect(v.ran).toBe(true);
		expect(v.compileOrder).toEqual(["sources_1:C:/p/rtl/blinker.v", "sources_1:C:/p/rtl/top.v", "sim_1:C:/p/sim/tb_top.v"]);
		expect(v.ipStatus).toEqual({ clk_wiz_0: "up to date", fifo_0: "upgrade to 13.2 available" });
		expect(v.files).toEqual(["C:/p/constraints/top.xdc"]);
	});

	it("does not call an IP locked just because a read-only open locks it", () => {
		const v = parseInspectOutput("AB_IP clk_wiz_0 locked=1 upgrade=\nAB_DONE\n");
		expect(v.ipStatus).toEqual({ clk_wiz_0: "up to date" });
	});

	it("treats output without the done marker as a failed stage", () => {
		const v = parseInspectOutput("ERROR: [Common 17-69] Command failed: Project file 'x' does not exist\n");
		expect(v.ran).toBe(false);
		expect(v.error).toMatch(/Command failed/);
	});

	it("merges into offline facts and removes the unknowns it answered", async () => {
		const facts = await collectProjectFacts(path.join(fixtures, "xpr-demo"));
		const merged = mergeVivadoFacts(facts, parseInspectOutput(CAPTURED));
		expect(merged.ips[0]!.status).toBe("up to date");
		expect(merged.unknowns.some((u) => /IP status/.test(u))).toBe(false);
		expect(merged.unknowns.some((u) => /compile order/i.test(u))).toBe(false);
		expect(merged.vivado?.ran).toBe(true);
	});
	it("keeps compile order and IP status unknown when no rows answered them", async () => {
		const facts = await collectProjectFacts(path.join(fixtures, "xpr-demo"));
		const merged = mergeVivadoFacts(facts, parseInspectOutput("AB_DONE\n"));
		expect(merged.unknowns).toEqual(facts.unknowns);
		expect(merged.ips).toEqual(facts.ips);
	});
});

describe("Vivado stage runner", () => {
 it.each([
  { name: "complete", code: 0, timedOut: false, output: CAPTURED, ok: true },
  { name: "warnings", code: 0, timedOut: false, output: "WARNING: ordinary warning\nCRITICAL WARNING: review constraints\n" + CAPTURED, ok: true },
  { name: "failed after done", code: 1, timedOut: false, output: CAPTURED + "ERROR: cleanup failed\n", ok: false },
  { name: "interrupted after done", code: null, timedOut: false, output: CAPTURED, ok: false },
  { name: "timeout after partial output", code: null, timedOut: true, output: "AB_ORDER sources_1 top.v\nWARNING: waiting\n", ok: false },
  { name: "missing completion", code: 0, timedOut: false, output: "AB_ORDER sources_1 top.v\n", ok: false },
  { name: "fatal despite zero exit", code: 0, timedOut: false, output: CAPTURED + "ERROR: inspection failed\n", ok: false },
 ])("requires successful completed inspection: $name", async ({ code, timedOut, output, ok }) => {
  const v = await runVivadoStage("x.xpr", { vivado: "fixture", scratchDir: await tmp(), exec: async () => ({ code, timedOut, output }) });
  expect(v.ran).toBe(ok);
  if (!ok) {
   expect(v.error).toBeTruthy();
   expect(v.compileOrder).toBeUndefined();
   if (output.includes("ERROR:")) expect(v.error).toContain("failed");
  }
 });
 it("preserves offline facts on a launch exception", async () => {
  const facts = await collectProjectFacts(path.join(fixtures, "xpr-demo"));
  const v = await runVivadoStage("x.xpr", { vivado: "fixture", scratchDir: await tmp(), exec: async () => { throw new Error("launch failed"); } });
  expect(v).toMatchObject({ ran: false, error: expect.stringContaining("launch failed") });
  const merged = mergeVivadoFacts(facts, v);
  expect(merged.filesets).toEqual(facts.filesets);
  expect(merged.ips).toEqual(facts.ips);
  expect(merged.unknowns).toEqual(expect.arrayContaining(facts.unknowns));
 });
	it("reports 'vivado stage unavailable' as an unknown when Vivado is missing, not an error", async () => {
		const facts = await collectProjectFacts(path.join(fixtures, "xpr-demo"));
		const v = await runVivadoStage(path.join(fixtures, "xpr-demo", "demo.xpr"), { vivado: undefined, scratchDir: await tmp(), env: { PATH: "" }, search: false });
		expect(v).toMatchObject({ ran: false, error: expect.stringMatching(/vivado stage unavailable/) });
		const merged = mergeVivadoFacts(facts, v);
		expect(merged.unknowns.some((u) => /vivado stage unavailable/.test(u))).toBe(true);
	});

	it("handles a failing Vivado (fixture with a missing source) without throwing, and keeps scratch files out of the project", async () => {
		const scratch = await tmp();
		const project = path.join(fixtures, "vivado-fail");
		const before = (await readdir(project, { recursive: true })).sort();
		let seenTcl = "";
		const v = await runVivadoStage(path.join(project, "broken.xpr"), {
			vivado: "fake-vivado", scratchDir: scratch, timeoutMs: 1000,
			exec: async (_bin, args, cwd) => {
				seenTcl = args.join(" ");
				expect(cwd).toBe(scratch);
				return { code: 1, output: "ERROR: [Project 1-5] Failed to open project", timedOut: false };
			},
		});
		expect(v.ran).toBe(false);
		expect(v.error).toMatch(/Failed to open project|exit 1/);
		expect(seenTcl).toContain(scratch.replace(/\\/g, "/").split("/").pop()!);
		expect((await readdir(project, { recursive: true })).sort()).toEqual(before);
	});

	it("reports a timeout", async () => {
		const v = await runVivadoStage("x.xpr", { vivado: "fake", scratchDir: await tmp(), timeoutMs: 5, exec: async () => ({ code: null, output: "", timedOut: true }) });
		expect(v).toMatchObject({ ran: false, error: expect.stringMatching(/timed out/) });
	});
});

const realVivado = findVivado();
describe.skipIf(!realVivado)("real Vivado (only when found)", () => {
	it("inspects the fixture .xpr read-only", async () => {
		const v = await runVivadoStage(path.join(fixtures, "xpr-demo", "demo.xpr"), { scratchDir: await tmp(), timeoutMs: 120_000 });
		console.log("REAL VIVADO RESULT", JSON.stringify(v).slice(0, 800));
		expect(typeof v.ran).toBe("boolean");
	}, 130_000);
});
