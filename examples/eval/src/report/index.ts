import fs from "node:fs";
import path from "node:path";
import { summarizeReport } from "./analyze.ts";
import { loadSuiteRuns } from "./loaders.ts";
import { renderHtmlReport, renderTasksCsv } from "./render.ts";
import type { LoadRunsOptions, RenderOptions, ReportData } from "./types.ts";

export * from "./types.ts";
export * from "./loaders.ts";
export * from "./analyze.ts";
export * from "./render.ts";

export interface GenerateReportOptions extends LoadRunsOptions, RenderOptions {
	outDir?: string;
}

export interface GenerateReportResult {
	outDir: string;
	htmlPath: string;
	csvPath: string;
	data: ReportData;
}

export async function generateReport(options: GenerateReportOptions = {}): Promise<GenerateReportResult> {
	const root = path.resolve(options.root ?? "runs");
	const stamp = new Date().toISOString().replace(/[:.]/g, "-");
	const outDir = path.resolve(options.outDir ?? path.join(root, "reports", stamp));
	const records = await loadSuiteRuns(options);
	const data = summarizeReport(records);
	const html = renderHtmlReport(data, options);
	const csv = renderTasksCsv(records);

	fs.mkdirSync(outDir, { recursive: true });
	const htmlPath = path.join(outDir, "report.html");
	const csvPath = path.join(outDir, "tasks.csv");
	fs.writeFileSync(htmlPath, html, "utf8");
	fs.writeFileSync(csvPath, csv, "utf8");

	return { outDir, htmlPath, csvPath, data };
}
