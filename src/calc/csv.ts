import { parseQFormat } from "./fixed.ts";
import type { GoldenCompareResult, GoldenMismatch, GoldenProblem } from "./golden.ts";

export interface CsvRow {
	line: number;
	cells: string[];
}

export interface ParsedCsv {
	headers: string[];
	rows: CsvRow[];
}

export interface CsvColumnStats {
	name: string;
	min: number;
	max: number;
	mean: number;
	rms: number;
}

export interface CsvLimitRange {
	min?: number;
	max?: number;
}

export interface CsvLimitCrossing {
	column: string;
	bound: "min" | "max";
	limit: number;
	line: number;
	value: number;
}

export interface CsvSummaryOptions {
	columns?: string[];
	goldenText?: string;
	keyColumn?: string;
	tolerance?: number;
	lsb?: number;
	limits?: Record<string, CsvLimitRange>;
}

export interface CsvSummaryResult {
	rowCount: number;
	columns: string[];
	stats: CsvColumnStats[];
	crossings: CsvLimitCrossing[];
	golden?: GoldenCompareResult;
	summaryText: string;
}

export type CsvPlotType = "line" | "step" | "scatter";

export interface CsvPlotOptions {
	title?: string;
	plotType: CsvPlotType;
	columns: string[];
	xColumn?: string;
	goldenText?: string;
	keyColumn?: string;
	qFormats?: Record<string, string>;
	yMin?: number;
	yMax?: number;
	grid?: boolean;
}

export interface CsvPlotPoint {
	x: number;
	y: number;
	rawY?: number;
}

export interface CsvPlotSeries {
	name: string;
	points: CsvPlotPoint[];
	isGolden?: boolean;
	qFormat?: string;
}

export interface CsvPlotData {
	title: string;
	plotType: CsvPlotType;
	xLabel: string;
	yLabel: string;
	grid: boolean;
	yMin?: number;
	yMax?: number;
	rowCount: number;
	series: CsvPlotSeries[];
}

const MAX_SUMMARY_LINES = 20;
const MAX_CROSSINGS_PER_BOUND = 3;
const MAX_CROSSINGS_COLLECTED = 12;
const MAX_PLOT_POINTS = 1000;

/** Parses CSV text supporting quoted fields and escaped quotes, rejecting malformed structure. */
export function parseCsv(text: string, label = "CSV"): ParsedCsv {
	const normalized = text.replace(/\r\n?/g, "\n");
	const records: CsvRow[] = [];
	let cells: string[] = [];
	let field = "";
	let inQuotes = false;
	let fieldStarted = false;
	let justClosedQuote = false;
	let wasQuoted = false;
	let line = 1;
	let recordStartLine = 1;

	const finishRecord = () => {
		cells.push(field.trim());
		records.push({ line: recordStartLine, cells });
		cells = [];
		field = "";
		fieldStarted = false;
		justClosedQuote = false;
		wasQuoted = false;
	};

	for (let i = 0; i < normalized.length; i++) {
		const ch = normalized[i]!;

		if (inQuotes) {
			if (ch === "\"") {
				if (i + 1 < normalized.length && normalized[i + 1] === "\"") {
					field += "\"";
					i++;
				} else {
					inQuotes = false;
					justClosedQuote = true;
				}
			} else {
				if (ch === "\n") line++;
				field += ch;
			}
			continue;
		}

		if (justClosedQuote) {
			if (ch === " " || ch === "\t") continue;
			if (ch === ",") {
				cells.push(field.trim());
				field = "";
				fieldStarted = false;
				justClosedQuote = false;
				wasQuoted = false;
				continue;
			}
			if (ch === "\n") {
				finishRecord();
				line++;
				recordStartLine = line;
				continue;
			}
			throw new Error(`Malformed ${label}: unexpected character after closing quote at line ${line}.`);
		}

		if (!fieldStarted) {
			if (ch === " " || ch === "\t") continue;
			if (ch === "\"") {
				inQuotes = true;
				wasQuoted = true;
				fieldStarted = true;
				field = "";
				continue;
			}
			if (ch === ",") {
				cells.push("");
				field = "";
				continue;
			}
			if (ch === "\n") {
				if (cells.length > 0) {
					finishRecord();
				}
				line++;
				recordStartLine = line;
				continue;
			}
			fieldStarted = true;
			field += ch;
			continue;
		}

		if (ch === "\"") {
			throw new Error(`Malformed ${label}: unexpected quote in unquoted field at line ${line}.`);
		}
		if (ch === ",") {
			cells.push(field.trim());
			field = "";
			fieldStarted = false;
			wasQuoted = false;
			continue;
		}
		if (ch === "\n") {
			finishRecord();
			line++;
			recordStartLine = line;
			continue;
		}
		field += ch;
	}

	if (inQuotes) {
		throw new Error(`Malformed ${label}: unclosed quote starting at line ${recordStartLine}.`);
	}
	if (cells.length > 0 || fieldStarted || wasQuoted) {
		finishRecord();
	}

	if (records.length === 0) {
		throw new Error(`${label} must have a header row and at least one data row.`);
	}
	const headerRecord = records[0]!;
	const headers = headerRecord.cells.map((h) => h.trim());
	const seenHeaders = new Set<string>();
	for (let i = 0; i < headers.length; i++) {
		const h = headers[i]!;
		if (!h) {
			throw new Error(`Empty header name at ${label} column ${i + 1}.`);
		}
		if (seenHeaders.has(h)) {
			throw new Error(`Duplicate header "${h}" in ${label}.`);
		}
		seenHeaders.add(h);
	}

	const rows = records.slice(1);
	if (rows.length === 0) {
		throw new Error(`${label} must have at least one data row.`);
	}
	for (const row of rows) {
		if (row.cells.length !== headers.length) {
			throw new Error(`Row at ${label} line ${row.line} has ${row.cells.length} columns, expected ${headers.length}.`);
		}
	}

	return { headers, rows };
}

function resolveColumnIndex(headers: string[], column: string, label: string): number {
	const idx = headers.indexOf(column);
	if (idx < 0) {
		throw new Error(`Column "${column}" not found in ${label} header (${headers.join(", ")}).`);
	}
	return idx;
}

function parseNumericCell(raw: string | undefined, column: string, label: string, line: number): number {
	const text = (raw ?? "").trim();
	if (!text) {
		throw new Error(`Blank value in column "${column}" at ${label} line ${line}.`);
	}
	const value = Number(text);
	if (!Number.isFinite(value)) {
		throw new Error(`Non-numeric value "${text}" in column "${column}" at ${label} line ${line}.`);
	}
	return value;
}

function alignGoldenRows(
	sim: ParsedCsv,
	golden: ParsedCsv,
	keyColumn?: string,
): Array<{ simRow: CsvRow; goldRow: CsvRow }> {
	const pairs: Array<{ simRow: CsvRow; goldRow: CsvRow }> = [];
	if (keyColumn) {
		const simKeyIdx = resolveColumnIndex(sim.headers, keyColumn, "Simulation");
		const goldKeyIdx = resolveColumnIndex(golden.headers, keyColumn, "Golden");
		const goldMap = new Map<string, CsvRow>();
		for (const gr of golden.rows) {
			const key = (gr.cells[goldKeyIdx] ?? "").trim();
			if (!key) {
				throw new Error(`Blank key in column "${keyColumn}" at Golden line ${gr.line}.`);
			}
			if (goldMap.has(key)) {
				throw new Error(`Duplicate key "${key}" (golden line ${gr.line}) in golden CSV.`);
			}
			goldMap.set(key, gr);
		}
		const seenSimKeys = new Set<string>();
		for (const sr of sim.rows) {
			const key = (sr.cells[simKeyIdx] ?? "").trim();
			if (!key) {
				throw new Error(`Blank key in column "${keyColumn}" at Simulation line ${sr.line}.`);
			}
			if (seenSimKeys.has(key)) {
				throw new Error(`Duplicate key "${key}" (sim line ${sr.line}) in simulation CSV.`);
			}
			const gr = goldMap.get(key);
			if (!gr) {
				throw new Error(`Key "${key}" (sim line ${sr.line}) not found in golden CSV.`);
			}
			seenSimKeys.add(key);
			pairs.push({ simRow: sr, goldRow: gr });
		}
		for (const [key, gr] of goldMap) {
			if (!seenSimKeys.has(key)) {
				throw new Error(`Key "${key}" (golden line ${gr.line}) missing in simulation CSV.`);
			}
		}
		return pairs;
	}

	if (sim.rows.length !== golden.rows.length) {
		throw new Error(`Row count mismatch: sim has ${sim.rows.length} rows, golden has ${golden.rows.length}.`);
	}
	for (let i = 0; i < sim.rows.length; i++) {
		pairs.push({ simRow: sim.rows[i]!, goldRow: golden.rows[i]! });
	}
	return pairs;
}

function compareParsedCsv(
	sim: ParsedCsv,
	golden: ParsedCsv,
	opts: { columns: string[]; keyColumn?: string; tolerance?: number; lsb?: number },
): GoldenCompareResult {
	if (opts.columns.length === 0) {
		throw new Error("Specify at least one column to compare.");
	}
	const absTol = (opts.tolerance ?? 0) * (opts.lsb ?? 1);
	if (!Number.isFinite(absTol) || absTol < 0) {
		throw new Error("Tolerance must be a non-negative finite number.");
	}

	const simCols = opts.columns.map((name) => ({ name, idx: resolveColumnIndex(sim.headers, name, "Simulation") }));
	const goldCols = opts.columns.map((name) => ({ name, idx: resolveColumnIndex(golden.headers, name, "Golden") }));
	const pairs = alignGoldenRows(sim, golden, opts.keyColumn);

	let compared = 0;
	let mismatchCount = 0;
	let firstMismatch: GoldenMismatch | undefined;
	let largestDiff: { row: number; column: string; diff: number } | undefined;
	const problems: GoldenProblem[] = [];

	for (const { simRow, goldRow } of pairs) {
		for (let c = 0; c < simCols.length; c++) {
			const sc = simCols[c]!;
			const gc = goldCols[c]!;
			const got = parseNumericCell(simRow.cells[sc.idx], sc.name, "sim", simRow.line);
			const want = parseNumericCell(goldRow.cells[gc.idx], gc.name, "golden", goldRow.line);
			compared++;
			const diff = Math.abs(got - want);
			if (!largestDiff || diff > largestDiff.diff) {
				largestDiff = { row: simRow.line, column: sc.name, diff };
			}
			if (diff > absTol) {
				mismatchCount++;
				if (!firstMismatch) {
					firstMismatch = { row: simRow.line, column: sc.name, got, want, diff };
				}
				problems.push({
					file: "sim.csv",
					line: simRow.line,
					severity: "error",
					message: `${sc.name}: got ${got}, want ${want} (diff ${diff.toPrecision(4)} > tol ${absTol.toPrecision(4)})`,
					source: "golden_compare",
				});
			}
		}
	}

	return {
		pass: mismatchCount === 0,
		compared,
		mismatchCount,
		firstMismatch,
		largestDiff,
		problems,
	};
}

function formatNum(value: number): string {
	if (Object.is(value, -0)) return "0";
	if (Number.isInteger(value)) return String(value);
	return Number(value.toPrecision(6)).toString();
}

function validateLimits(
	limits: Record<string, CsvLimitRange> | undefined,
	headers: string[],
): Array<{ name: string; idx: number; min?: number; max?: number }> {
	if (!limits) return [];
	const validated: Array<{ name: string; idx: number; min?: number; max?: number }> = [];
	for (const [name, range] of Object.entries(limits)) {
		const idx = resolveColumnIndex(headers, name, "CSV");
		if (range.min !== undefined && !Number.isFinite(range.min)) {
			throw new Error(`Invalid min limit for column "${name}": must be a finite number.`);
		}
		if (range.max !== undefined && !Number.isFinite(range.max)) {
			throw new Error(`Invalid max limit for column "${name}": must be a finite number.`);
		}
		if (range.min !== undefined && range.max !== undefined && range.min > range.max) {
			throw new Error(`Invalid limits for column "${name}": min (${range.min}) > max (${range.max}).`);
		}
		validated.push({ name, idx, min: range.min, max: range.max });
	}
	return validated;
}

function formatSummaryText(
	rowCount: number,
	stats: CsvColumnStats[],
	hasLimits: boolean,
	crossings: CsvLimitCrossing[],
	totalCrossings: number,
	golden?: GoldenCompareResult,
): string {
	const headerLine = `Rows: ${rowCount} (${stats.length} column${stats.length === 1 ? "" : "s"})`;
	const goldenLines: string[] = [];
	if (golden) {
		if (golden.pass) {
			const maxDiff = golden.largestDiff ? formatNum(golden.largestDiff.diff) : "0";
			goldenLines.push(`Golden: pass (${golden.compared} compared, max diff ${maxDiff})`);
		} else {
			goldenLines.push(`Golden: fail (${golden.mismatchCount} of ${golden.compared} mismatched)`);
			if (golden.firstMismatch) {
				const m = golden.firstMismatch;
				goldenLines.push(
					`  First mismatch: line ${m.row} ${m.column}, got ${formatNum(m.got)}, want ${formatNum(m.want)} (diff ${formatNum(m.diff)})`,
				);
			}
		}
	}

	const limitHeader = hasLimits
		? totalCrossings === 0
			? ["Limits: pass (0 crossings)"]
			: [`Limits: ${totalCrossings} crossing${totalCrossings === 1 ? "" : "s"}`]
		: [];

	const reservedForFooter = goldenLines.length + limitHeader.length;
	const maxStatsBudget = Math.max(1, MAX_SUMMARY_LINES - 1 - reservedForFooter - (crossings.length > 0 ? 1 : 0));

	const statLines: string[] = [];
	if (stats.length <= maxStatsBudget) {
		for (const s of stats) {
			statLines.push(`${s.name}: min=${formatNum(s.min)}, max=${formatNum(s.max)}, mean=${formatNum(s.mean)}, rms=${formatNum(s.rms)}`);
		}
	} else {
		const keep = Math.max(1, maxStatsBudget - 1);
		for (let i = 0; i < keep; i++) {
			const s = stats[i]!;
			statLines.push(`${s.name}: min=${formatNum(s.min)}, max=${formatNum(s.max)}, mean=${formatNum(s.mean)}, rms=${formatNum(s.rms)}`);
		}
		statLines.push(`... (${stats.length - keep} more columns omitted)`);
	}

	const lines = [headerLine, ...statLines, ...limitHeader];
	if (crossings.length > 0) {
		const remaining = MAX_SUMMARY_LINES - lines.length - goldenLines.length;
		if (remaining > 0) {
			const needTruncationLine = totalCrossings > crossings.length || crossings.length > remaining;
			const maxShown = Math.min(crossings.length, needTruncationLine ? Math.max(0, remaining - 1) : remaining);
			for (let i = 0; i < maxShown; i++) {
				const c = crossings[i]!;
				const op = c.bound === "min" ? "<" : ">";
				lines.push(`  ${c.column} line ${c.line}: ${formatNum(c.value)} (${op} ${c.bound} ${formatNum(c.limit)})`);
			}
			const omitted = totalCrossings - maxShown;
			if (omitted > 0) {
				lines.push(`  ... (${omitted} more crossings omitted)`);
			}
		}
	}

	lines.push(...goldenLines);
	if (lines.length <= MAX_SUMMARY_LINES) {
		return lines.join("\n");
	}
	const trimmed = lines.slice(0, MAX_SUMMARY_LINES - 1);
	trimmed.push(`... (${lines.length - (MAX_SUMMARY_LINES - 1)} more lines omitted)`);
	return trimmed.join("\n");
}

/** Summarizes CSV numeric columns, checks limits, optionally compares against golden CSV, and caps output to 20 lines. */
export function summarizeCsv(csvText: string, options?: CsvSummaryOptions): CsvSummaryResult {
	const parsed = parseCsv(csvText, "CSV");

	let columns: string[];
	if (options?.columns !== undefined) {
		if (options.columns.length === 0) {
			throw new Error("Specify at least one column to summarize.");
		}
		columns = Array.from(new Set(options.columns));
	} else if (options?.keyColumn !== undefined && parsed.headers.length > 1) {
		columns = parsed.headers.filter((h) => h !== options.keyColumn);
	} else {
		columns = [...parsed.headers];
	}

	const colIndices = columns.map((name) => ({
		name,
		idx: resolveColumnIndex(parsed.headers, name, "CSV"),
	}));
	const limitSpecs = validateLimits(options?.limits, parsed.headers);

	const accumulators = colIndices.map((c) => ({
		name: c.name,
		idx: c.idx,
		min: Infinity,
		max: -Infinity,
		sum: 0,
		sumSq: 0,
	}));

	const crossings: CsvLimitCrossing[] = [];
	const boundCounts = new Map<string, number>();
	let totalCrossings = 0;

	const recordCrossing = (crossing: CsvLimitCrossing) => {
		totalCrossings++;
		const key = `${crossing.column}:${crossing.bound}`;
		const count = boundCounts.get(key) ?? 0;
		if (count < MAX_CROSSINGS_PER_BOUND && crossings.length < MAX_CROSSINGS_COLLECTED) {
			crossings.push(crossing);
			boundCounts.set(key, count + 1);
		}
	};

	const checkedExtraIndices = new Map<number, string>();
	for (const spec of limitSpecs) {
		if (!colIndices.some((c) => c.idx === spec.idx)) {
			checkedExtraIndices.set(spec.idx, spec.name);
		}
	}

	for (const row of parsed.rows) {
		const rowValues = new Map<number, number>();
		for (const acc of accumulators) {
			const val = parseNumericCell(row.cells[acc.idx], acc.name, "CSV", row.line);
			rowValues.set(acc.idx, val);
			if (val < acc.min) acc.min = val;
			if (val > acc.max) acc.max = val;
			acc.sum += val;
			acc.sumSq += val * val;
		}
		for (const [idx, name] of checkedExtraIndices) {
			const val = parseNumericCell(row.cells[idx], name, "CSV", row.line);
			rowValues.set(idx, val);
		}
		for (const spec of limitSpecs) {
			const val = rowValues.get(spec.idx)!;
			if (spec.min !== undefined && val < spec.min) {
				recordCrossing({ column: spec.name, bound: "min", limit: spec.min, line: row.line, value: val });
			}
			if (spec.max !== undefined && val > spec.max) {
				recordCrossing({ column: spec.name, bound: "max", limit: spec.max, line: row.line, value: val });
			}
		}
	}

	const rowCount = parsed.rows.length;
	const stats: CsvColumnStats[] = accumulators.map((acc) => ({
		name: acc.name,
		min: acc.min,
		max: acc.max,
		mean: acc.sum / rowCount,
		rms: Math.sqrt(acc.sumSq / rowCount),
	}));

	let golden: GoldenCompareResult | undefined;
	if (options?.goldenText !== undefined) {
		const goldenParsed = parseCsv(options.goldenText, "Golden");
		golden = compareParsedCsv(parsed, goldenParsed, {
			columns,
			keyColumn: options.keyColumn,
			tolerance: options.tolerance,
			lsb: options.lsb,
		});
	}

	const summaryText = formatSummaryText(
		rowCount,
		stats,
		limitSpecs.length > 0,
		crossings,
		totalCrossings,
		golden,
	);

	return {
		rowCount,
		columns,
		stats,
		crossings,
		golden,
		summaryText,
	};
}

function sampleIndices(count: number, maxPoints: number): number[] {
	if (count <= maxPoints) {
		return Array.from({ length: count }, (_, i) => i);
	}
	const indices: number[] = [];
	const step = (count - 1) / (maxPoints - 1);
	for (let i = 0; i < maxPoints; i++) {
		indices.push(i === maxPoints - 1 ? count - 1 : Math.round(i * step));
	}
	return indices;
}

/** Builds bounded plot series data from CSV text, with optional Q-format scaling and golden overlay. */
export function buildCsvPlotData(csvText: string, options: CsvPlotOptions): CsvPlotData {
	if (options.plotType !== "line" && options.plotType !== "step" && options.plotType !== "scatter") {
		throw new Error(`Invalid plot type "${String(options.plotType)}". Use line, step, or scatter.`);
	}
	if (options.columns.length === 0) {
		throw new Error("Specify at least one column to plot.");
	}
	if (options.plotType === "scatter" && (!options.xColumn || !options.xColumn.trim())) {
		throw new Error("Scatter plots require an xColumn.");
	}
	if (options.yMin !== undefined && !Number.isFinite(options.yMin)) {
		throw new Error("yMin must be a finite number.");
	}
	if (options.yMax !== undefined && !Number.isFinite(options.yMax)) {
		throw new Error("yMax must be a finite number.");
	}
	if (options.yMin !== undefined && options.yMax !== undefined && options.yMin >= options.yMax) {
		throw new Error(`Invalid Y range: yMin (${options.yMin}) must be less than yMax (${options.yMax}).`);
	}

	const qScales = new Map<string, { format: string; scale: number }>();
	if (options.qFormats) {
		for (const [col, fmtStr] of Object.entries(options.qFormats)) {
			const fmt = parseQFormat(fmtStr);
			qScales.set(col, { format: fmtStr.trim(), scale: Math.pow(2, fmt.n) });
		}
	}

	const parsed = parseCsv(csvText, "CSV");
	const columns = Array.from(new Set(options.columns));
	const yCols = columns.map((name) => ({
		name,
		idx: resolveColumnIndex(parsed.headers, name, "CSV"),
		q: qScales.get(name),
	}));

	const xColName = options.xColumn?.trim() || undefined;
	const xIdx = xColName ? resolveColumnIndex(parsed.headers, xColName, "CSV") : undefined;

	const xValues: number[] = [];
	const simYValues = yCols.map(() => [] as CsvPlotPoint[]);

	for (let r = 0; r < parsed.rows.length; r++) {
		const row = parsed.rows[r]!;
		const x = xIdx !== undefined
			? parseNumericCell(row.cells[xIdx], xColName!, "CSV", row.line)
			: r;
		xValues.push(x);

		for (let c = 0; c < yCols.length; c++) {
			const col = yCols[c]!;
			const raw = parseNumericCell(row.cells[col.idx], col.name, "CSV", row.line);
			if (col.q) {
				simYValues[c]!.push({ x, y: raw / col.q.scale, rawY: raw });
			} else {
				simYValues[c]!.push({ x, y: raw });
			}
		}
	}

	let goldenPairs: Array<{ simIdx: number; goldRow: CsvRow }> | undefined;
	let goldenParsed: ParsedCsv | undefined;
	if (options.goldenText !== undefined) {
		goldenParsed = parseCsv(options.goldenText, "Golden");
		const aligned = alignGoldenRows(parsed, goldenParsed, options.keyColumn);
		const rowIndexMap = new Map<CsvRow, number>();
		for (let i = 0; i < parsed.rows.length; i++) {
			rowIndexMap.set(parsed.rows[i]!, i);
		}
		goldenPairs = aligned.map(({ simRow, goldRow }) => ({
			simIdx: rowIndexMap.get(simRow)!,
			goldRow,
		}));
	}

	const goldenYValues = yCols.map(() => [] as CsvPlotPoint[]);
	if (goldenParsed && goldenPairs) {
		const goldenCols = yCols.map((c) => ({
			name: c.name,
			idx: resolveColumnIndex(goldenParsed.headers, c.name, "Golden"),
			q: c.q,
		}));
		const goldenXIdx = !options.keyColumn && xColName && goldenParsed.headers.includes(xColName)
			? goldenParsed.headers.indexOf(xColName)
			: undefined;

		for (let i = 0; i < goldenPairs.length; i++) {
			const { simIdx, goldRow } = goldenPairs[i]!;
			const x = goldenXIdx !== undefined
				? parseNumericCell(goldRow.cells[goldenXIdx], xColName!, "Golden", goldRow.line)
				: xValues[simIdx]!;

			for (let c = 0; c < goldenCols.length; c++) {
				const gc = goldenCols[c]!;
				const raw = parseNumericCell(goldRow.cells[gc.idx], gc.name, "Golden", goldRow.line);
				if (gc.q) {
					goldenYValues[c]!.push({ x, y: raw / gc.q.scale, rawY: raw });
				} else {
					goldenYValues[c]!.push({ x, y: raw });
				}
			}
		}
	}

	const keepIndices = sampleIndices(parsed.rows.length, MAX_PLOT_POINTS);
	const pickPoints = (pts: CsvPlotPoint[]) => keepIndices.map((idx) => pts[idx]!);

	const series: CsvPlotSeries[] = [];
	for (let c = 0; c < yCols.length; c++) {
		const col = yCols[c]!;
		const entry: CsvPlotSeries = {
			name: col.name,
			points: pickPoints(simYValues[c]!),
		};
		if (col.q) entry.qFormat = col.q.format;
		series.push(entry);
	}

	if (goldenParsed) {
		for (let c = 0; c < yCols.length; c++) {
			const col = yCols[c]!;
			const entry: CsvPlotSeries = {
				name: `${col.name} (golden)`,
				points: pickPoints(goldenYValues[c]!),
				isGolden: true,
			};
			if (col.q) entry.qFormat = col.q.format;
			series.push(entry);
		}
	}

	const singleCol = yCols.length === 1 ? yCols[0]! : undefined;
	const yLabel = singleCol
		? (singleCol.q ? `${singleCol.name} (${singleCol.q.format})` : singleCol.name)
		: "Value";

	const result: CsvPlotData = {
		title: options.title?.trim() || "CSV plot",
		plotType: options.plotType,
		xLabel: xColName ?? "Sample",
		yLabel,
		grid: options.grid ?? true,
		rowCount: parsed.rows.length,
		series,
	};
	if (options.yMin !== undefined) result.yMin = options.yMin;
	if (options.yMax !== undefined) result.yMax = options.yMax;
	return result;
}
