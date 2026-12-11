import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadAgent } from "../src/agent.ts";
import { realExec } from "../src/tools/index.ts";
import { vivadoReport } from "../src/tools/vivado_report.ts";
import type { ToolContext } from "../src/types.ts";

const tempDirs: string[] = [];
afterEach(async () => { while (tempDirs.length) await rm(tempDirs.pop()!, { recursive: true, force: true }); });
const ctx = (workspace: string): ToolContext => ({ workspace, exec: realExec, commands: { compile: [], simulate: [] } });

const UTIL = `1. CLB Logic
+----------------------------+------+-------+------------+-----------+-------+
|          Site Type         | Used | Fixed | Prohibited | Available | Util% |
+----------------------------+------+-------+------------+-----------+-------+
| CLB LUTs                   |  120 |     0 |          0 |    216960 |  0.06 |
|   LUT as Logic             |  100 |     0 |          0 |    216960 |  0.05 |
|   LUT as Memory            |   20 |     0 |          0 |     99840 |  0.02 |
| CLB Registers              |   80 |     0 |          0 |    433920 |  0.02 |
+----------------------------+------+-------+------------+-----------+-------+
| Block RAM Tile             |  1.5 |     0 |          0 |       480 |  0.31 |
|   RAMB36/FIFO*            |    1 |     0 |          0 |       480 |  0.21 |
|   RAMB18                   |    1 |     0 |          0 |       960 |  0.10 |
| URAM                       |    0 |     0 |          0 |        64 |  0.00 |
| DSPs                       |    2 |     0 |          0 |      1824 |  0.11 |
| Bonded IOB                 |    5 |     5 |          0 |       280 |  1.79 |
| BUFGCE                     |    1 |     0 |          0 |       144 |  0.69 |
`;
const TIMING = `Design Timing Summary
---------------------

    WNS(ns)      TNS(ns)  TNS Failing Endpoints  TNS Total Endpoints      WHS(ns)      THS(ns)  THS Failing Endpoints  THS Total Endpoints     WPWS(ns)     TPWS(ns)  TPWS Failing Endpoints  TPWS Total Endpoints
    -------      -------  ---------------------  -------------------      -------      -------  ---------------------  -------------------      --------     --------  ----------------------  --------------------
     -0.512       -3.100                      7                  120        0.012        0.000                      0                  120        4.650        0.000                       0                   100

1. checking no_clock (0)
2. checking unconstrained_internal_endpoints (4)
`;
const CLOCKS = `Clock  Period(ns)  Waveform(ns)  Attributes  Sources
clk    10.000       {0.000 5.000}  P           {clk}
`;
const PATHS = `Slack (VIOLATED) :        -0.512ns  (required time - arrival time)
  Source:                 a_reg/C
  Destination:            b_reg/D
  Path Group:             clk
  Requirement:            10.000ns  (clk rise@10.000ns - clk rise@0.000ns)
    Data Path Delay:        10.2ns  (logic 4.1ns (40%)  route 6.1ns (60%))
    Logic Levels:           6
                         clocked by clk
Slack (MET) :             0.300ns  (required time - arrival time)
  Source:                 c_reg/C
  Destination:            d_reg/D
  Requirement:            10.000ns
    Data Path Delay:        2.0ns  (logic 1.0ns (50%)  route 1.0ns (50%))
    Logic Levels:           2
`;
const POWER = `| Total On-Chip Power (W)  | 0.812        |
| Dynamic (W)              | 0.300        |
| Device Static (W)        | 0.512        |
| Junction Temperature (C) | 26.1         |
`;
const DRC = `| Ruleid  | Severity         | Description                | Violations |
| NSTD-1  | Critical Warning | Unspecified I/O Standard   | 3          |
| UCIO-1  | Critical Warning | Unconstrained Logical Port | 3          |
| RTSTAT-1 | Error | Unrouted nets | 1 |
`;
const INTER = `| From Clock | To Clock | WNS(ns) | TNS(ns) | Path Req (WNS)(ns) | Clock Pair Classification | Inter-Clock Constraints |
| clk | clk2 | 1.0 | 0.0 | 10.0 | Timed | Default |
| clk | clk3 | NA | NA | NA | No Common Period | Default |
`;
const CLKUTIL = `| BUFGCE | 2 | 144 | 0 | 0 | 0 |
| MMCM | 1 | 10 | 0 | 0 | 0 |
`;

async function reports(files: Record<string, string>, sub = "top"): Promise<string> {
	const ws = await mkdtemp(path.join(os.tmpdir(), "viv-rep-"));
	tempDirs.push(ws);
	const dir = path.join(ws, "runs", "vivado_build", sub);
	await mkdir(dir, { recursive: true });
	for (const [n, t] of Object.entries(files)) await writeFile(path.join(dir, n), t);
	return ws;
}
const all = { "utilization.rpt": UTIL, "timing_summary.rpt": TIMING, "clocks.rpt": CLOCKS, "worst_setup_paths.rpt": PATHS, "power.rpt": POWER, "drc.rpt": DRC, "clock_interaction.rpt": INTER, "clock_utilization.rpt": CLKUTIL, "route_status.rpt": "Design Route Status\n                                               :      # nets :\n   # of logical nets.......................... :         107 :\n       # of routable nets..................... :          72 :\n           # of fully routed nets............. :          72 :\n       # of nets with routing errors.......... :           0 :\n", "top.bit": "x" };

describe("vivado_report", () => {
	it("utilization", async () => {
		const r = await vivadoReport.run({ kind: "utilization" }, ctx(await reports(all)));
		expect(r.ok).toBe(true);
		expect(r.text).toContain("LUT | 120 | 216960 | 0.06");
		expect(r.text).toContain("LUTRAM | 20");
		expect(r.text).toContain("BRAM tiles | 1.5 | 480 | 0.31");
		expect(r.text).toContain("DSP | 2");
		expect(r.text).toContain("BUFG | 1");
	});
	it("timing", async () => {
		const r = await vivadoReport.run({ kind: "timing", top: "top" }, ctx(await reports(all)));
		expect(r.text).toContain("WNS -0.512 ns, TNS -3.1 ns, failing endpoints 7 of 120  FAILED");
		expect(r.text).toContain("WHS 0.012");
		expect(r.text).toContain("unconstrained_internal_endpoints 4");
	});
	it("clocks", async () => {
		const r = await vivadoReport.run({ kind: "clocks" }, ctx(await reports(all)));
		expect(r.text).toContain("clk | 10 | 100.00 | {0.000 5.000}");
		expect(r.text).toContain("clk -> clk3: No Common Period");
		expect(r.text).not.toContain("clk2");
		expect(r.text).toContain("BUFGCE 2/144");
	});
	it("paths", async () => {
		const r = await vivadoReport.run({ kind: "paths" }, ctx(await reports(all)));
		expect(r.text).toContain("-0.512 | a_reg/C -> b_reg/D | 6 | 10.000ns | 4.1/6.1");
		expect(r.text).toContain("0.3 | c_reg/C -> d_reg/D");
	});
	it("power and drc", async () => {
		const ws = await reports(all);
		const p = await vivadoReport.run({ kind: "power" }, ctx(ws));
		expect(p.text).toContain("Total on-chip power: 0.812 W");
		expect(p.text).toContain("Junction temperature: 26.1 C");
		const d = await vivadoReport.run({ kind: "drc" }, ctx(ws));
		expect(d.text).toContain("1 errors, 6 critical warnings");
		expect(d.text).toContain("NSTD-1");
	});
	it("summary combines the headlines", async () => {
		const r = await vivadoReport.run({ kind: "summary" }, ctx(await reports(all)));
		expect(r.text).toContain("WNS -0.512");
		expect(r.text).toContain("LUT 120/216960 (0.06%)");
		expect(r.text).toContain("clk 10 ns (100.0 MHz)");
		expect(r.text).toContain("unrouted nets 0");
		expect(r.text).toContain("Bitstream: runs/vivado_build/top/top.bit");
		expect(r.text.split("\n").length).toBeLessThan(60);
	});
	it("names a missing report and its stage", async () => {
		const ws = await reports({ "post_synth_utilization.rpt": UTIL });
		const r = await vivadoReport.run({ kind: "power" }, ctx(ws));
		expect(r.ok).toBe(false);
		expect(r.text).toContain("power.rpt is missing");
		expect(r.text).toContain("impl");
		const u = await vivadoReport.run({ kind: "utilization" }, ctx(ws));
		expect(u.text).toContain("post_synth_utilization.rpt");
	});
	it("checks arguments and folders", async () => {
		const ws = await reports(all);
		expect((await vivadoReport.run({ kind: "nope" }, ctx(ws))).ok).toBe(false);
		expect((await vivadoReport.run({ kind: "drc", dir: "../x" }, ctx(ws))).text).toContain("outside");
		const empty = await mkdtemp(path.join(os.tmpdir(), "viv-none-"));
		tempDirs.push(empty);
		expect((await vivadoReport.run({ kind: "drc" }, ctx(empty))).text).toContain("Run vivado_build first");
	});
	it("is chat-only for the FPGA agent", async () => {
		const fpga = path.resolve("agents/fpga");
		const workflow = await loadAgent(fpga);
		expect(workflow.specs.map((s) => s.name)).not.toContain("vivado_report");
		expect(workflow.systemPrompt).not.toContain("vivado_report");
		const chat = await loadAgent(fpga, { chat: true });
		expect(chat.specs.map((s) => s.name)).toContain("vivado_report");
		expect(chat.systemPrompt).toContain("vivado_report");
	});
});
