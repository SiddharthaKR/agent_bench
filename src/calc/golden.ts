export interface GoldenProblem {
	file: string;
	line: number;
	column?: number;
	severity: "error" | "warning";
	message: string;
	source: string;
}

export interface GoldenMismatch {
	row: number;
	column: string;
	got: number;
	want: number;
	diff: number;
}

export interface GoldenCompareOptions {
	columns: string[];
	keyColumn?: string;
	tolerance?: number;
	lsb?: number;
	simFile?: string;
}

export interface GoldenCompareResult {
	pass: boolean;
	compared: number;
	mismatchCount: number;
	firstMismatch?: GoldenMismatch;
	largestDiff?: { row: number; column: string; diff: number };
	problems: GoldenProblem[];
}

interface ParsedCsv {
	headers: string[];
	rows: Array<{ line: number; cells: string[] }>;
}

function parseCsv(text: string, label: string): ParsedCsv {
	const rawLines = text.replace(/\r\n?/g, "\n").split("\n");
	const nonEmpty: Array<{ line: number; text: string }> = [];
	for (let i = 0; i < rawLines.length; i++) {
		const t = rawLines[i]!.trim();
		if (t) nonEmpty.push({ line: i + 1, text: t });
	}
	if (nonEmpty.length < 2) {
		throw new Error(`${label} CSV must have a header row and at least one data row.`);
	}
	const headers = nonEmpty[0]!.text.split(",").map((h) => h.trim());
	const rows = nonEmpty.slice(1).map((r) => ({
		line: r.line,
		cells: r.text.split(",").map((c) => c.trim()),
	}));
	return { headers, rows };
}

function parseNumberCell(raw: string | undefined, column: string, label: string, line: number): number {
	const text = (raw ?? "").trim();
	if (!text) throw new Error(`Blank value in column "${column}" at ${label} line ${line}.`);
	const value = Number(text);
	if (!Number.isFinite(value)) throw new Error(`Non-numeric value in column "${column}" at ${label} line ${line}.`);
	return value;
}

/** Compares two CSV texts by key column or row number within an absolute or LSB tolerance. */
export function compareCsv(simText: string, goldenText: string, opts: GoldenCompareOptions): GoldenCompareResult {
	const sim = parseCsv(simText, "Simulation");
	const golden = parseCsv(goldenText, "Golden");
	if (opts.columns.length === 0) {
		throw new Error("Specify at least one column to compare.");
	}

	const absTol = (opts.tolerance ?? 0) * (opts.lsb ?? 1);
	if (!Number.isFinite(absTol) || absTol < 0) {
		throw new Error("Tolerance must be a non-negative finite number.");
	}

	const simCols = opts.columns.map((c) => {
		const idx = sim.headers.indexOf(c);
		if (idx < 0) throw new Error(`Column "${c}" missing in simulation CSV.`);
		return { name: c, idx };
	});
	const goldCols = opts.columns.map((c) => {
		const idx = golden.headers.indexOf(c);
		if (idx < 0) throw new Error(`Column "${c}" missing in golden CSV.`);
		return { name: c, idx };
	});

	const pairs: Array<{ simRow: { line: number; cells: string[] }; goldRow: { line: number; cells: string[] } }> = [];
	if (opts.keyColumn) {
		const simKeyIdx = sim.headers.indexOf(opts.keyColumn);
		const goldKeyIdx = golden.headers.indexOf(opts.keyColumn);
		if (simKeyIdx < 0) throw new Error(`Key column "${opts.keyColumn}" missing in simulation CSV.`);
		if (goldKeyIdx < 0) throw new Error(`Key column "${opts.keyColumn}" missing in golden CSV.`);
		const goldMap = new Map<string, { line: number; cells: string[] }>();
		for (const r of golden.rows) {
			const key = r.cells[goldKeyIdx] ?? "";
			if (goldMap.has(key)) {
				throw new Error(`Duplicate key "${key}" (golden line ${r.line}) in golden CSV.`);
			}
			goldMap.set(key, r);
		}
		const seenSimKeys = new Set<string>();
		for (const sr of sim.rows) {
			const key = sr.cells[simKeyIdx] ?? "";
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
	} else {
		if (sim.rows.length !== golden.rows.length) {
			throw new Error(`Row count mismatch: sim has ${sim.rows.length} rows, golden has ${golden.rows.length}.`);
		}
		for (let i = 0; i < sim.rows.length; i++) {
			pairs.push({ simRow: sim.rows[i]!, goldRow: golden.rows[i]! });
		}
	}

	let compared = 0;
	let mismatchCount = 0;
	let firstMismatch: GoldenMismatch | undefined;
	let largestDiff: { row: number; column: string; diff: number } | undefined;
	const problems: GoldenProblem[] = [];
	const simFile = opts.simFile ?? "sim.csv";

	for (const { simRow, goldRow } of pairs) {
		for (let c = 0; c < simCols.length; c++) {
			const sc = simCols[c]!;
			const gc = goldCols[c]!;
			const got = parseNumberCell(simRow.cells[sc.idx], sc.name, "sim", simRow.line);
			const want = parseNumberCell(goldRow.cells[gc.idx], gc.name, "golden", goldRow.line);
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
					file: simFile,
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
