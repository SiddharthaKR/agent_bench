import { describe, expect, it } from "vitest";
import { mkdtemp, mkdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	checkBdFreshness,
	checkWorkspaceBdFreshness,
	type BdStatFn,
} from "../src/fpga/bd-freshness.ts";

function fakeStat(mtimes: Record<string, number>): BdStatFn {
	return (filePath) => {
		if (Object.hasOwn(mtimes, filePath)) {
			return { mtimeMs: mtimes[filePath]! };
		}
		const err = new Error(`ENOENT: ${filePath}`) as NodeJS.ErrnoException;
		err.code = "ENOENT";
		throw err;
	};
}

describe("bd-freshness", () => {
	it("reports fresh when wrapper >= bd/tcl and bitstream/xsa >= wrapper", async () => {
		const report = await checkBdFreshness(
			{
				bd: "bd/design_1.bd",
				tcl: "bd/design_1.tcl",
				wrapper: "hdl/design_1_wrapper.v",
				bitstream: "out/design_1.bit",
				xsa: "out/design_1.xsa",
			},
			fakeStat({
				"bd/design_1.bd": 1000,
				"bd/design_1.tcl": 1000,
				"hdl/design_1_wrapper.v": 2000,
				"out/design_1.bit": 3000,
				"out/design_1.xsa": 3000,
			}),
		);

		expect(report.fresh).toBe(true);
		expect(report.missing).toEqual([]);
		expect(report.stale).toEqual([]);
		expect(report.summary).toContain("up to date");
	});

	it("treats equal mtimes as fresh", async () => {
		const report = await checkBdFreshness(
			{
				tcl: "bd/design_1.tcl",
				wrapper: "hdl/design_1_wrapper.v",
				bitstream: "out/design_1.bit",
			},
			fakeStat({
				"bd/design_1.tcl": 5000,
				"hdl/design_1_wrapper.v": 5000,
				"out/design_1.bit": 5000,
			}),
		);

		expect(report.fresh).toBe(true);
		expect(report.stale).toEqual([]);
		expect(report.missing).toEqual([]);
	});

	it("reports stale generated artefacts across bd/tcl -> wrapper -> bitstream/xsa", async () => {
		const report = await checkBdFreshness(
			{
				bd: "bd/design_1.bd",
				tcl: "bd/design_1.tcl",
				wrapper: "hdl/design_1_wrapper.v",
				bitstream: "out/design_1.bit",
				xsa: "out/design_1.xsa",
			},
			fakeStat({
				"bd/design_1.bd": 4000,
				"bd/design_1.tcl": 1000,
				"hdl/design_1_wrapper.v": 3000,
				"out/design_1.bit": 2000,
				"out/design_1.xsa": 5000,
			}),
		);

		expect(report.fresh).toBe(false);
		expect(report.missing).toEqual([]);
		expect(report.stale).toHaveLength(2);

		const wrapperStale = report.stale.find((s) => s.kind === "wrapper");
		expect(wrapperStale).toBeDefined();
		expect(wrapperStale!.newerThan.map((n) => n.kind)).toEqual(["bd"]);

		const bitStale = report.stale.find((s) => s.kind === "bitstream");
		expect(bitStale).toBeDefined();
		expect(bitStale!.newerThan.map((n) => n.kind)).toEqual(["wrapper", "bd"]);

		expect(report.stale.find((s) => s.kind === "xsa")).toBeUndefined();
		expect(report.summary).toContain("Stale");
		expect(report.summary).toContain("hdl/design_1_wrapper.v");
		expect(report.summary).toContain("out/design_1.bit");
	});

	it("detects stale bitstream/xsa even when wrapper path is omitted", async () => {
		const report = await checkBdFreshness(
			{
				tcl: "bd/design_1.tcl",
				xsa: "out/design_1.xsa",
			},
			fakeStat({
				"bd/design_1.tcl": 5000,
				"out/design_1.xsa": 2000,
			}),
		);

		expect(report.fresh).toBe(false);
		expect(report.stale).toHaveLength(1);
		expect(report.stale[0]!.kind).toBe("xsa");
		expect(report.stale[0]!.newerThan.map((n) => n.kind)).toEqual(["tcl"]);
	});

	it("reports missing files without masking staleness on existing ones", async () => {
		const report = await checkBdFreshness(
			{
				tcl: "bd/design_1.tcl",
				wrapper: "hdl/design_1_wrapper.v",
				bitstream: "out/design_1.bit",
				xsa: "out/design_1.xsa",
			},
			fakeStat({
				"bd/design_1.tcl": 5000,
				"hdl/design_1_wrapper.v": 3000,
			}),
		);

		expect(report.fresh).toBe(false);
		expect(report.missing).toEqual([
			{ kind: "xsa", path: "out/design_1.xsa" },
			{ kind: "bitstream", path: "out/design_1.bit" },
		]);
		expect(report.stale).toHaveLength(1);
		expect(report.stale[0]!.kind).toBe("wrapper");
		expect(report.summary).toContain("Missing");
		expect(report.summary).toContain("out/design_1.bit");
	});

	it("discovers workspace BD files and checks real file mtimes", async () => {
		const ws = await mkdtemp(join(tmpdir(), "fpga-bd-fresh-"));
		try {
			await mkdir(join(ws, "bd"), { recursive: true });
			await mkdir(join(ws, "hdl"), { recursive: true });
			const tclPath = join(ws, "bd", "design_1.tcl");
			const wrapperPath = join(ws, "hdl", "design_1_wrapper.v");
			const bitPath = join(ws, "design_1.bit");

			await writeFile(tclPath, "create_bd_cell -type ip -vlnv generic:ip:axi_gpio:2.0 g0\n", "utf8");
			await writeFile(wrapperPath, "module design_1_wrapper(); endmodule\n", "utf8");
			await writeFile(bitPath, "bitstream", "utf8");

			await utimes(tclPath, 1000, 1000);
			await utimes(wrapperPath, 2000, 2000);
			await utimes(bitPath, 3000, 3000);

			const okRes = await checkWorkspaceBdFreshness(ws);
			expect(okRes.ok).toBe(true);

			await utimes(tclPath, 4000, 4000);
			const staleRes = await checkWorkspaceBdFreshness(ws);
			expect(staleRes.ok).toBe(false);
			expect(staleRes.text).toContain("Stale");
			expect(staleRes.text).toContain("design_1_wrapper.v");
			expect(staleRes.text).toContain("design_1.bit");
		} finally {
			await rm(ws, { recursive: true, force: true });
		}
	});
});
