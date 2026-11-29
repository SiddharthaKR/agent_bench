import { describe, expect, it } from "vitest";
import { buildCsvPlotData, parseCsv, summarizeCsv } from "../src/calc/csv.ts";

describe("parseCsv", () => {
	it("parses quoted fields with commas, escaped quotes, and CRLF line endings", () => {
		const csv = "\"col,1\",\"col\"\"2\",val\r\n\"hello, world\",\"a\"\"b\",1.5\r\nplain,ok,2.5\r\n";
		const parsed = parseCsv(csv);
		expect(parsed.headers).toEqual(["col,1", "col\"2", "val"]);
		expect(parsed.rows).toEqual([
			{ line: 2, cells: ["hello, world", "a\"b", "1.5"] },
			{ line: 3, cells: ["plain", "ok", "2.5"] },
		]);
	});

	it("rejects unclosed quotes and malformed quote placement", () => {
		expect(() => parseCsv("a,b\n\"unclosed,2\n")).toThrow(/quote/i);
		expect(() => parseCsv("a,b\nfoo\"bar,2\n")).toThrow(/quote/i);
		expect(() => parseCsv("a,b\n\"foo\"bar,2\n")).toThrow(/quote/i);
	});

	it("rejects empty or header-only CSV", () => {
		expect(() => parseCsv("")).toThrow(/header/i);
		expect(() => parseCsv("   \n  \n")).toThrow(/header/i);
		expect(() => parseCsv("a,b\n")).toThrow(/data row/i);
	});

	it("rejects duplicate headers, missing headers, and mismatched row column counts", () => {
		expect(() => parseCsv("a,a\n1,2\n")).toThrow(/duplicate/i);
		expect(() => parseCsv("a,,b\n1,2,3\n")).toThrow(/empty header/i);
		expect(() => parseCsv("a,b\n1\n")).toThrow(/columns/i);
		expect(() => parseCsv("a,b\n1,2,3\n")).toThrow(/columns/i);
	});
});

describe("summarizeCsv", () => {
	it("computes min, max, mean, and RMS for selected columns", () => {
		const csv = "label,a,b\n\"s,0\",1,-3\n\"s,1\",3,5\n";
		const res = summarizeCsv(csv, { columns: ["a", "b"] });
		expect(res.rowCount).toBe(2);
		expect(res.columns).toEqual(["a", "b"]);
		expect(res.stats).toHaveLength(2);
		expect(res.stats[0]).toEqual({
			name: "a",
			min: 1,
			max: 3,
			mean: 2,
			rms: expect.closeTo(Math.sqrt((1 + 9) / 2), 10),
		});
		expect(res.stats[1]).toEqual({
			name: "b",
			min: -3,
			max: 5,
			mean: 1,
			rms: expect.closeTo(Math.sqrt((9 + 25) / 2), 10),
		});
		expect(res.summaryText.split("\n").length).toBeLessThanOrEqual(20);
	});

	it("rejects blank, non-numeric, and non-finite cells", () => {
		expect(() => summarizeCsv("a,b\n,1\n")).toThrow(/blank/i);
		expect(() => summarizeCsv("a,b\nabc,1\n")).toThrow(/non-numeric/i);
		expect(() => summarizeCsv("a,b\nNaN,1\n")).toThrow(/non-numeric/i);
		expect(() => summarizeCsv("a,b\nInfinity,1\n")).toThrow(/non-numeric/i);
	});

	it("checks limits and reports first crossing rows with CSV line numbers", () => {
		const csv = "t,v\n0,0.5\n1,1.2\n2,-0.8\n3,1.5\n";
		const ok = summarizeCsv(csv, { limits: { v: { min: -1, max: 2 } } });
		expect(ok.crossings).toHaveLength(0);

		const bad = summarizeCsv(csv, { limits: { v: { min: -0.5, max: 1.0 } } });
		expect(bad.crossings.length).toBeGreaterThanOrEqual(2);
		expect(bad.crossings[0]).toMatchObject({ column: "v", bound: "max", line: 3, value: 1.2 });
		expect(bad.crossings.some((c) => c.bound === "min" && c.line === 4 && c.value === -0.8)).toBe(true);
		expect(bad.summaryText).toContain("line 3");
		expect(bad.summaryText.split("\n").length).toBeLessThanOrEqual(20);
	});

	it("caps summaryText to at most 20 lines on large CSV fixtures with many crossings and columns", () => {
		const rows = ["t,v"];
		for (let i = 0; i < 300; i++) {
			rows.push(`${i},${i * 0.1}`);
		}
		const largeRes = summarizeCsv(rows.join("\n"), {
			limits: { v: { min: 1, max: 5 } },
		});
		expect(largeRes.rowCount).toBe(300);
		expect(largeRes.summaryText.split("\n").length).toBeLessThanOrEqual(20);

		const headers = Array.from({ length: 30 }, (_, i) => `c${i}`);
		const wideCsv = [headers.join(","), headers.map((_, i) => String(i)).join(",")].join("\n");
		const wideRes = summarizeCsv(wideCsv);
		expect(wideRes.stats).toHaveLength(30);
		expect(wideRes.summaryText.split("\n").length).toBeLessThanOrEqual(20);
	});

	it("compares against golden CSV with keyColumn, tolerance, and LSB", () => {
		const sim = "idx,i,q\n1,0.5,-0.5\n0,1.0001,0.0\n";
		const golden = "idx,i,q\n0,1.0,0.0\n1,0.5,-0.4999\n";
		const passRes = summarizeCsv(sim, {
			columns: ["i", "q"],
			goldenText: golden,
			keyColumn: "idx",
			tolerance: 2,
			lsb: 1 / 8192,
		});
		expect(passRes.golden?.pass).toBe(true);

		const failGolden = "idx,i,q\n0,1.0,0.0\n1,0.6,-0.5\n";
		const failRes = summarizeCsv(sim, {
			columns: ["i", "q"],
			goldenText: failGolden,
			keyColumn: "idx",
			tolerance: 0.01,
		});
		expect(failRes.golden?.pass).toBe(false);
		expect(failRes.golden?.firstMismatch).toMatchObject({
			row: 2,
			column: "i",
			got: 0.5,
			want: 0.6,
		});
		expect(failRes.summaryText).toContain("got 0.5");

		expect(() => summarizeCsv("idx,i\n0,1\n", {
			columns: ["i"],
			goldenText: "idx,i\n0,1\n1,2\n",
			keyColumn: "idx",
		})).toThrow(/missing/i);
		expect(() => summarizeCsv("idx,i\n0,\n", {
			columns: ["i"],
			goldenText: "idx,i\n0,1\n",
			keyColumn: "idx",
		})).toThrow(/blank/i);
	});
});

describe("buildCsvPlotData", () => {
	it("builds line and step plots using sample index when xColumn is omitted", () => {
		const csv = "a,b\n10,20\n15,25\n";
		const line = buildCsvPlotData(csv, {
			title: "Signal trace",
			plotType: "line",
			columns: ["a", "b"],
		});
		expect(line.title).toBe("Signal trace");
		expect(line.plotType).toBe("line");
		expect(line.xLabel).toBe("Sample");
		expect(line.grid).toBe(true);
		expect(line.rowCount).toBe(2);
		expect(line.series).toEqual([
			{ name: "a", points: [{ x: 0, y: 10 }, { x: 1, y: 15 }] },
			{ name: "b", points: [{ x: 0, y: 20 }, { x: 1, y: 25 }] },
		]);

		const step = buildCsvPlotData("v\n42\n", {
			plotType: "step",
			columns: ["v"],
			grid: false,
		});
		expect(step.plotType).toBe("step");
		expect(step.grid).toBe(false);
		expect(step.rowCount).toBe(1);
		expect(step.series[0]?.points).toEqual([{ x: 0, y: 42 }]);
	});

	it("builds scatter plots requiring xColumn and preserves non-monotonic X order", () => {
		const csv = "x,y\n2,4\n-1,1\n3,9\n";
		expect(() => buildCsvPlotData(csv, { plotType: "scatter", columns: ["y"] })).toThrow(/xColumn/i);
		const scatter = buildCsvPlotData(csv, {
			plotType: "scatter",
			columns: ["y"],
			xColumn: "x",
			yMin: -2,
			yMax: 10,
		});
		expect(scatter.xLabel).toBe("x");
		expect(scatter.yMin).toBe(-2);
		expect(scatter.yMax).toBe(10);
		expect(scatter.series[0]?.points).toEqual([
			{ x: 2, y: 4 },
			{ x: -1, y: 1 },
			{ x: 3, y: 9 },
		]);
	});

	it("applies qFormats scaling and preserves Q format metadata and source values", () => {
		const csv = "t,sig\n0,16384\n1,-32768\n";
		const plot = buildCsvPlotData(csv, {
			plotType: "line",
			columns: ["sig"],
			xColumn: "t",
			qFormats: { sig: "Q1.15" },
		});
		expect(plot.series[0]?.qFormat).toBe("Q1.15");
		expect(plot.series[0]?.points[0]).toMatchObject({ x: 0, y: 0.5, rawY: 16384 });
		expect(plot.series[0]?.points[1]).toMatchObject({ x: 1, y: -1, rawY: -32768 });

		expect(() => buildCsvPlotData(csv, {
			plotType: "line",
			columns: ["sig"],
			qFormats: { sig: "bad_q" },
		})).toThrow(/Q format/i);
	});

	it("aligns goldenText series by keyColumn and marks isGolden", () => {
		const sim = "idx,t,y\n1,10,0.52\n0,0,0.01\n";
		const golden = "idx,t,y\n0,0,0.0\n1,10,0.5\n";
		const plot = buildCsvPlotData(sim, {
			plotType: "line",
			columns: ["y"],
			xColumn: "t",
			goldenText: golden,
			keyColumn: "idx",
		});
		expect(plot.series).toHaveLength(2);
		expect(plot.series[0]).toMatchObject({
			name: "y",
			points: [{ x: 10, y: 0.52 }, { x: 0, y: 0.01 }],
		});
		expect(plot.series[0]?.isGolden).toBeUndefined();
		expect(plot.series[1]).toMatchObject({
			name: "y (golden)",
			isGolden: true,
			points: [{ x: 10, y: 0.5 }, { x: 0, y: 0 }],
		});
	});

	it("rejects invalid plotType, missing headers, non-finite values, and invalid Y bounds", () => {
		expect(() => buildCsvPlotData("a\n1\n", { plotType: "histogram" as never, columns: ["a"] })).toThrow(/plot type/i);
		expect(() => buildCsvPlotData("a\n1\n", { plotType: "line", columns: [] })).toThrow(/column/i);
		expect(() => buildCsvPlotData("a\n1\n", { plotType: "line", columns: ["missing"] })).toThrow(/not found/i);
		expect(() => buildCsvPlotData("a\nNaN\n", { plotType: "line", columns: ["a"] })).toThrow(/non-numeric/i);
		expect(() => buildCsvPlotData("a\n1\n", { plotType: "line", columns: ["a"], yMin: 5, yMax: 5 })).toThrow(/yMin/i);
	});

	it("bounds series point count on large CSV inputs while preserving rowCount", () => {
		const lines = ["x,y"];
		for (let i = 0; i < 5000; i++) {
			lines.push(`${i},${Math.sin(i * 0.01)}`);
		}
		const plot = buildCsvPlotData(lines.join("\n"), {
			plotType: "line",
			columns: ["y"],
			xColumn: "x",
		});
		expect(plot.rowCount).toBe(5000);
		expect(plot.series[0]!.points.length).toBeLessThanOrEqual(1000);
		expect(plot.series[0]!.points[0]!.x).toBe(0);
		expect(plot.series[0]!.points.at(-1)!.x).toBe(4999);
	});
});
