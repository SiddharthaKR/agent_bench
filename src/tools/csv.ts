import * as fs from "node:fs/promises";
import type { ToolSpec, ToolOutput as ToolResult } from "../types.ts";
import { resolveInWorkspace } from "./paths.ts";
import { summarizeCsv, buildCsvPlotData, type CsvLimitRange } from "../calc/csv.ts";
import type { CsvPlotType } from "../shared/api.ts";

function parseCols(val: unknown): string[] | undefined {
	if (val === undefined || val === null) return undefined;
	const s = String(val).trim();
	if (!s) return undefined;
	return s.split(",").map((c) => c.trim()).filter(Boolean);
}

function parseRecord(val: unknown): Record<string, unknown> | undefined {
	if (val === undefined || val === null) return undefined;
	if (typeof val === "string") {
		try {
			return JSON.parse(val) as Record<string, unknown>;
		} catch {
			return undefined;
		}
	}
	if (typeof val === "object") return val as Record<string, unknown>;
	return undefined;
}

export const csvSummary: ToolSpec = {
	name: "csv_summary",
	summary: "Summarise a project CSV file: row count, min/max/mean/RMS per column, limit crossings, and optional golden comparison.",
	args: [
		{ name: "path", type: "string", required: true, help: "Path to CSV file inside the project." },
		{ name: "columns", type: "string", required: false, help: "Comma-separated column names to include. Omit for all numeric columns." },
		{ name: "golden", type: "string", required: false, help: "Path to golden CSV for comparison, or inline CSV text." },
		{ name: "key_column", type: "string", required: false, help: "Column used to align rows for golden comparison." },
		{ name: "tolerance", type: "number", required: false, help: "Absolute tolerance for golden comparison." },
		{ name: "lsb", type: "number", required: false, help: "LSB tolerance for golden comparison." },
		{ name: "limits", type: "string", required: false, help: "JSON object: {\"col\": {\"min\": 0, \"max\": 1}} per column." },
	],
	async run(args, { workspace }): Promise<ToolResult> {
		const pathResult = resolveInWorkspace(workspace, String(args.path ?? ""));
		if (!pathResult.ok) return { ok: false, text: pathResult.text };

		let csvText: string;
		try {
			csvText = await fs.readFile(pathResult.abs, "utf8");
		} catch {
			return { ok: false, text: `Could not read ${args.path}: file not found or unreadable.` };
		}

		let goldenText: string | undefined;
		if (args.golden !== undefined && String(args.golden).trim()) {
			const g = String(args.golden).trim();
			// Treat as a path if it doesn't contain newlines
			if (!g.includes("\n") && !g.includes(",")) {
				const gr = resolveInWorkspace(workspace, g);
				if (!gr.ok) return { ok: false, text: gr.text };
				try {
					goldenText = await fs.readFile(gr.abs, "utf8");
				} catch {
					return { ok: false, text: `Could not read golden file ${g}.` };
				}
			} else {
				goldenText = g;
			}
		}

		try {
			const result = summarizeCsv(csvText, {
				columns: parseCols(args.columns),
				goldenText,
				keyColumn: args.key_column !== undefined ? String(args.key_column) : undefined,
				tolerance: args.tolerance !== undefined ? Number(args.tolerance) : undefined,
				lsb: args.lsb !== undefined ? Number(args.lsb) : undefined,
				limits: parseRecord(args.limits) as Record<string, CsvLimitRange> | undefined,
			});
			return { ok: true, text: result.summaryText };
		} catch (err) {
			return { ok: false, text: (err as Error).message };
		}
	},
};

export const csvPlot: ToolSpec = {
	name: "csv_plot",
	summary: "Plot columns from a project CSV file. Returns an interactive chart card in the session feed.",
	args: [
		{ name: "path", type: "string", required: true, help: "Path to CSV file inside the project." },
		{ name: "type", type: "string", required: false, help: "line (default), step, or scatter." },
		{ name: "columns", type: "string", required: true, help: "Comma-separated Y-axis column names." },
		{ name: "x_column", type: "string", required: false, help: "Column to use as X axis. Omit to use sample index." },
		{ name: "golden", type: "string", required: false, help: "Path to golden CSV for overlay, or inline CSV text." },
		{ name: "key_column", type: "string", required: false, help: "Key column for golden alignment." },
		{ name: "q_formats", type: "string", required: false, help: "JSON object: {\"col\": \"Q2.14\"} for fixed-point interpretation." },
		{ name: "y_min", type: "number", required: false, help: "Y axis minimum (locked range)." },
		{ name: "y_max", type: "number", required: false, help: "Y axis maximum (locked range)." },
		{ name: "grid", type: "string", required: false, help: "Show grid lines: true (default) or false." },
		{ name: "title", type: "string", required: false, help: "Chart title. Defaults to file name." },
	],
	async run(args, { workspace }): Promise<ToolResult> {
		const pathResult = resolveInWorkspace(workspace, String(args.path ?? ""));
		if (!pathResult.ok) return { ok: false, text: pathResult.text };

		let csvText: string;
		try {
			csvText = await fs.readFile(pathResult.abs, "utf8");
		} catch {
			return { ok: false, text: `Could not read ${args.path}: file not found or unreadable.` };
		}

		const cols = parseCols(args.columns);
		if (!cols || cols.length === 0) return { ok: false, text: "At least one column is required." };

		let goldenText: string | undefined;
		if (args.golden !== undefined && String(args.golden).trim()) {
			const g = String(args.golden).trim();
			if (!g.includes("\n") && !g.includes(",")) {
				const gr = resolveInWorkspace(workspace, g);
				if (!gr.ok) return { ok: false, text: gr.text };
				try {
					goldenText = await fs.readFile(gr.abs, "utf8");
				} catch {
					return { ok: false, text: `Could not read golden file ${g}.` };
				}
			} else {
				goldenText = g;
			}
		}

		const rawType = String(args.type ?? "line").toLowerCase();
		const plotType: CsvPlotType = rawType === "step" ? "step" : rawType === "scatter" ? "scatter" : "line";
		const grid = args.grid !== undefined ? String(args.grid).trim().toLowerCase() !== "false" : true;
		const qFormats = parseRecord(args.q_formats) as unknown as Record<string, string> | undefined;
		const yMin = args.y_min !== undefined ? Number(args.y_min) : undefined;
		const yMax = args.y_max !== undefined ? Number(args.y_max) : undefined;
		const title = args.title !== undefined ? String(args.title).trim() : String(args.path);

		try {
			const plotData = buildCsvPlotData(csvText, {
				title,
				plotType,
				columns: cols,
				xColumn: args.x_column !== undefined ? String(args.x_column) : undefined,
				goldenText,
				keyColumn: args.key_column !== undefined ? String(args.key_column) : undefined,
				qFormats,
				yMin,
				yMax,
				grid,
			});
			const summary = [`CSV plot: ${args.path}`, `${plotData.rowCount} rows, ${plotData.series.length} series plotted.`];
			for (const s of plotData.series) summary.push(`  ${s.name}: ${s.points.length} points${s.isGolden ? " (golden)" : ""}`);
			return { ok: true, text: summary.join("\n"), plotData };
		} catch (err) {
			return { ok: false, text: (err as Error).message };
		}
	},
};
