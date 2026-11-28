// Compares two VCD waveforms or a VCD waveform against a golden CSV; used by wave_diff.
import {
	formatVcdValue,
	readLines,
	readVcdHeader,
	selectSignals,
	streamFrames,
	toTicks,
	type VcdHeader,
	type VcdSignal,
} from "./vcd.ts";

function normalizeBits(raw: string): string {
	return /^[01]+$/.test(raw) ? BigInt("0b" + raw).toString() : raw;
}

function normalizeExpectedCsvValue(expected: string): string {
	return /^[xz]+$/i.test(expected) ? expected.toLowerCase() : BigInt(expected).toString();
}

async function* streamSamples(file: string, signals: VcdSignal[], scale: number) {
	const state = signals.map(() => "x");
	for await (const frame of streamFrames(file, signals)) {
		for (const [index, signal] of signals.entries()) {
			state[index] = frame.changes.get(signal.id) ?? state[index]!;
		}
		yield { time: frame.time * scale, state };
	}
}

function formatDiffReport(summary: string, signals: VcdSignal[], context: string[]): string {
	return [summary, "time\t" + signals.map(signal => signal.name).join("\t"), ...context].join("\n");
}

async function diffAgainstCsv(file: string, vcdHeader: VcdHeader, csvPath: string, names: string[]): Promise<string> {
	const rows = readLines(csvPath);
	try {
		const first = await rows.next();
		const columns = String(first.value ?? "").trim().split(",").map(col => col.trim());
		const timeCol = columns.indexOf("time");
		if (timeCol < 0) throw Error("Missing CSV time column.");

		const wanted = names.length ? names : columns.filter(col => col !== "time");
		const signals = selectSignals(vcdHeader, wanted);
		const colIndices = signals.map((signal, index) =>
			columns.includes(signal.name) ? columns.indexOf(signal.name) : columns.indexOf(wanted[index]!),
		);
		if (colIndices.includes(-1)) throw Error("Missing CSV signal column.");

		const wave = streamSamples(file, signals, 1);
		try {
			let nextSample = await wave.next();
			let state = signals.map(() => "x");
			let lastTime = -1;
			const context: string[] = [];
			let mismatch = "";
			let rowsAfter = 0;

			for await (const line of rows) {
				if (!line.trim()) continue;
				const row = line.split(",").map(cell => cell.trim());
				const time = toTicks(row[timeCol] ?? "", vcdHeader.timescale);
				if (time < lastTime) throw Error("CSV times must increase.");
				lastTime = time;

				while (!nextSample.done && nextSample.value.time <= time) {
					state = [...nextSample.value.state];
					nextSample = await wave.next();
				}
				if (mismatch) rowsAfter++;

				for (const [index, col] of colIndices.entries()) {
					const expected = row[col];
					if (!expected) throw Error("Missing CSV value.");
					if (!mismatch && normalizeBits(state[index]!) !== normalizeExpectedCsvValue(expected)) {
						mismatch = `Difference at time ${time} ${signals[index]!.name}: ${formatVcdValue(state[index]!)} vs ${expected}`;
					}
				}
				context.push(time + "\t" + colIndices.map((col, index) => formatVcdValue(state[index]!) + "/" + row[col]).join("\t"));
				if (!mismatch && context.length > 5) context.shift();
				if (rowsAfter === 5) break;
			}
			if (mismatch) return formatDiffReport(mismatch, signals, context);
		} finally {
			await wave.return(undefined);
		}
	} finally {
		await rows.return(undefined);
	}
	return "No sampled differences.";
}

async function diffAgainstVcd(file: string, vcdHeader: VcdHeader, otherPath: string, names: string[]): Promise<string> {
	const otherHeader = await readVcdHeader(otherPath);
	const otherNames = new Set(otherHeader.signals.map(signal => signal.name));
	const leftSignals = names.length ? selectSignals(vcdHeader, names) : vcdHeader.signals.filter(signal => otherNames.has(signal.name));
	if (!leftSignals.length) throw Error("No common signals.");

	const rightSignals = selectSignals(otherHeader, leftSignals.map(signal => signal.name));
	const leftStream = streamSamples(file, leftSignals, 1);
	const rightStream = streamSamples(otherPath, rightSignals, toTicks(otherHeader.timescale, vcdHeader.timescale));

	try {
		let leftFrame = await leftStream.next();
		let rightFrame = await rightStream.next();
		let leftValues = leftSignals.map(() => "x");
		let rightValues = rightSignals.map(() => "x");
		const context: string[] = [];
		let mismatch = "";
		let remainingAfter = 5;

		while (!leftFrame.done || !rightFrame.done) {
			const time = Math.min(leftFrame.done ? Infinity : leftFrame.value.time, rightFrame.done ? Infinity : rightFrame.value.time);
			if (!leftFrame.done && leftFrame.value.time === time) {
				leftValues = [...leftFrame.value.state];
				leftFrame = await leftStream.next();
			}
			if (!rightFrame.done && rightFrame.value.time === time) {
				rightValues = [...rightFrame.value.state];
				rightFrame = await rightStream.next();
			}
			const row = time + "\t" + leftValues.map((val, index) => formatVcdValue(val) + "/" + formatVcdValue(rightValues[index]!)).join("\t");
			const diffIndex = leftValues.findIndex((val, index) => normalizeBits(val) !== normalizeBits(rightValues[index]!));
			if (!mismatch && diffIndex >= 0) {
				mismatch = `Difference at time ${time} ${leftSignals[diffIndex]!.name}: ${formatVcdValue(leftValues[diffIndex]!)} vs ${formatVcdValue(rightValues[diffIndex]!)}`;
			} else if (mismatch) {
				remainingAfter--;
			}
			context.push(row);
			if (!mismatch && context.length > 5) context.shift();
			if (mismatch && !remainingAfter) break;
		}
		return mismatch ? formatDiffReport(mismatch, leftSignals, context) : "No differences.";
	} finally {
		await leftStream.return(undefined);
		await rightStream.return(undefined);
	}
}

/** Diff a VCD file against either a second VCD file or a sampled golden CSV. */
export async function diffWaveforms(
	file: string,
	vcdHeader: VcdHeader,
	other: string,
	names: string[],
	isCsv: boolean,
): Promise<string> {
	return isCsv
		? diffAgainstCsv(file, vcdHeader, other, names)
		: diffAgainstVcd(file, vcdHeader, other, names);
}
