import { createElement, createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CsvPlotData } from "../../../src/shared/api.ts";
import {
	clearRememberedPlotName,
	getRememberedPlotName,
	rasterizeSvgToPngDataUrl,
	rememberPlotName,
	resolveSvgForLightReport,
	savePlotPngApi,
} from "./plot-export.ts";
import { buildStepPath, computeNiceTicks, computeYBounds, PlotChart, SavePngButton } from "./PlotChart.tsx";

describe("plot-export", () => {
	afterEach(() => {
		clearRememberedPlotName();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it("resolves CSS variables to light-report colors, adds white background, and scales at least 2x", () => {
		const darkSvg = [
			'<svg viewBox="0 0 600 300" style="background: var(--bg)">',
			'<rect x="0" y="0" width="600" height="300" fill="var(--panel)" stroke="var(--border)"/>',
			'<line x1="10" y1="20" x2="590" y2="20" stroke="var(--line)"/>',
			'<text x="20" y="40" fill="var(--text)">Title</text>',
			'<text x="20" y="60" fill="var(--muted)">Subtitle</text>',
			'<polyline fill="none" stroke="var(--accent)" points="10,200 300,100 590,50"/>',
			'<circle cx="300" cy="100" r="3" fill="var(--unknown-custom, #334455)"/>',
			"</svg>",
		].join("");

		const resolved = resolveSvgForLightReport(darkSvg, {
			title: "Latency <Sweep> & Throughput",
			subtitle: "Run #1",
			width: 600,
			height: 300,
		});

		expect(resolved).not.toMatch(/var\(--[^)]+\)/);
		expect(resolved).toContain('xmlns="http://www.w3.org/2000/svg"');
		expect(resolved).toContain('<rect width="100%" height="100%" fill="#ffffff"/>');
		expect(resolved).toContain("#111827");
		expect(resolved).toContain("#4b5563");
		expect(resolved).toContain("#d1d5db");
		expect(resolved).toContain("#2563eb");
		expect(resolved).toContain("#334455");
		expect(resolved).toContain("Latency &lt;Sweep&gt; &amp; Throughput");
		expect(resolved).toContain("Run #1");

		const widthMatch = resolved.match(/\bwidth="(\d+)"/);
		const heightMatch = resolved.match(/\bheight="(\d+)"/);
		expect(Number(widthMatch?.[1])).toBeGreaterThanOrEqual(1200);
		expect(Number(heightMatch?.[1])).toBeGreaterThanOrEqual(600);
	});

	it("remembers and reuses plot names in session memory", () => {
		expect(getRememberedPlotName()).toBeNull();
		expect(rememberPlotName("  throughput-run-1  ")).toBe("throughput-run-1");
		expect(getRememberedPlotName()).toBe("throughput-run-1");
		expect(rememberPlotName("latency-sweep")).toBe("latency-sweep");
		expect(getRememberedPlotName()).toBe("latency-sweep");
		clearRememberedPlotName();
		expect(getRememberedPlotName()).toBeNull();
	});

	it("posts to /api/plots/png and handles ok, 409 conflict, and errors", async () => {
		const fetchMock = vi.fn()
			.mockResolvedValueOnce({
				ok: true,
				status: 200,
				json: async () => ({ ok: true, path: "plots/sweep.png" }),
			})
			.mockResolvedValueOnce({
				ok: false,
				status: 409,
				json: async () => ({ ok: false, exists: true, path: "plots/sweep.png", error: "plots/sweep.png already exists." }),
			})
			.mockResolvedValueOnce({
				ok: false,
				status: 400,
				json: async () => ({ error: "Invalid plot name." }),
			});
		vi.stubGlobal("fetch", fetchMock);

		const okRes = await savePlotPngApi({
			folder: "/proj",
			name: "sweep",
			data: "data:image/png;base64,iVBORw0KGgo=",
		});
		expect(okRes).toEqual({ ok: true, path: "plots/sweep.png" });
		expect(fetchMock).toHaveBeenNthCalledWith(1, "/api/plots/png", expect.objectContaining({
			method: "POST",
			headers: { "content-type": "application/json" },
		}));

		const conflictRes = await savePlotPngApi({
			folder: "/proj",
			name: "sweep",
			data: "data:image/png;base64,iVBORw0KGgo=",
		});
		expect(conflictRes).toEqual({
			ok: false,
			exists: true,
			path: "plots/sweep.png",
			error: "plots/sweep.png already exists.",
		});

		await expect(savePlotPngApi({ folder: "/proj", name: "../bad", data: "x" })).rejects.toThrow("Invalid plot name.");
	});

	it("rasterizes an SVG element onto a 2x+ offscreen canvas with white background", async () => {
		const fillRect = vi.fn();
		const drawImage = vi.fn();
		const ctx = { fillStyle: "", fillRect, drawImage };
		const canvas = {
			width: 0,
			height: 0,
			getContext: vi.fn(() => ctx),
			toDataURL: vi.fn(() => "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg=="),
		};

		vi.stubGlobal("document", {
			createElement: vi.fn((tag: string) => {
				if (tag === "canvas") return canvas;
				throw new Error(`Unexpected tag ${tag}`);
			}),
		});
		vi.stubGlobal("XMLSerializer", class {
			serializeToString() {
				return '<svg viewBox="0 0 500 250"><polyline stroke="var(--acc)" points="0,200 500,50"/></svg>';
			}
		});
		vi.stubGlobal("Image", class {
			onload: (() => void) | null = null;
			onerror: ((err: unknown) => void) | null = null;
			set src(_val: string) {
				queueMicrotask(() => this.onload?.());
			}
		});

		const fakeSvg = {
			getBoundingClientRect: () => ({ width: 500, height: 250 }),
			getAttribute: () => null,
			viewBox: { baseVal: { width: 500, height: 250 } },
		} as unknown as SVGSVGElement;

		const pngDataUrl = await rasterizeSvgToPngDataUrl(fakeSvg, "Exported Report");
		expect(pngDataUrl).toBe("data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==");
		expect(canvas.width).toBeGreaterThanOrEqual(1000);
		expect(canvas.height).toBeGreaterThanOrEqual(500);
		expect(ctx.fillStyle).toBe("#ffffff");
		expect(fillRect).toHaveBeenCalledWith(0, 0, canvas.width, canvas.height);
		expect(drawImage).toHaveBeenCalledTimes(1);
		expect(canvas.toDataURL).toHaveBeenCalledWith("image/png");
	});
});

describe("PlotChart and SavePngButton", () => {
	const sampleLineData: CsvPlotData = {
		title: "Filter Response",
		plotType: "line",
		xLabel: "Sample",
		yLabel: "Amplitude",
		grid: true,
		rowCount: 3,
		series: [
			{
				name: "dut_out",
				qFormat: "Q1.15",
				points: [
					{ x: 0, y: 0.1 },
					{ x: 1, y: 0.5 },
					{ x: 2, y: 0.9 },
				],
			},
			{
				name: "golden_ref",
				isGolden: true,
				points: [
					{ x: 0, y: 0.12 },
					{ x: 1, y: 0.52 },
					{ x: 2, y: 0.88 },
				],
			},
		],
	};

	it("renders line, step, and scatter plots with golden dashed stroke, grid, lock Y controls, and Save as PNG", () => {
		const lineHtml = renderToStaticMarkup(createElement(PlotChart, {
			data: sampleLineData,
			folder: "/proj",
			lockedYRange: { locked: true, min: 0, max: 1 },
		}));
		expect(lineHtml).toContain("Filter Response");
		expect(lineHtml).toContain("Sample");
		expect(lineHtml).toContain("Amplitude");
		expect(lineHtml).toContain("dut_out");
		expect(lineHtml).toContain("golden_ref");
		expect(lineHtml).toContain('stroke-dasharray="6 3"');
		expect(lineHtml).toContain("<polyline");
		expect(lineHtml).toContain("Grid");
		expect(lineHtml).toContain("Lock Y axis");
		expect(lineHtml).toContain("Save as PNG");
		expect(lineHtml).toContain('value="0"');
		expect(lineHtml).toContain('value="1"');

		const stepHtml = renderToStaticMarkup(createElement(PlotChart, {
			data: { ...sampleLineData, plotType: "step", grid: false },
			folder: "/proj",
		}));
		expect(stepHtml).toContain("<path");
		expect(stepHtml).not.toContain('data-plot-grid="true"');

		const scatterHtml = renderToStaticMarkup(createElement(PlotChart, {
			data: { ...sampleLineData, plotType: "scatter" },
			folder: "/proj",
		}));
		expect(scatterHtml).toContain("<circle");
		expect(scatterHtml).not.toContain("<polyline");
	});

	it("exports a reusable SavePngButton", () => {
		const ref = createRef<SVGSVGElement>();
		const html = renderToStaticMarkup(createElement(SavePngButton, {
			svgRef: ref,
			defaultName: "wave-capture",
			title: "Wave Capture",
			folder: "/proj",
		}));
		expect(html).toContain("Save as PNG");
	});

	it("computes clean Y bounds, nice ticks, and step paths", () => {
		expect(computeYBounds([{ x: 0, y: 5 }, { x: 1, y: 5 }])).toEqual({ min: 4, max: 6 });
		expect(computeYBounds([{ x: 0, y: 0 }, { x: 1, y: 10 }], { locked: true, min: -2, max: 12 })).toEqual({ min: -2, max: 12 });
		expect(computeNiceTicks(0, 10, 5).length).toBeGreaterThanOrEqual(2);
		expect(buildStepPath([{ x: 10, y: 20 }, { x: 30, y: 50 }, { x: 60, y: 10 }])).toBe("M 10 20 H 30 V 50 H 60 V 10");
	});
});
