/** Expand model-authored cycles into fixed-width vectors. The simulator owns the oracle. */
export function compileStimulus(text) {
	const cycles = JSON.parse(text);
	if (!Array.isArray(cycles) || !cycles.length || cycles.length > 64) throw new Error("Provide a JSON array of up to 64 cycle groups.");
	const vectors = [];
	let count = 0;
	const covered = new Set();
	for (const [index, row] of cycles.entries()) {
		if (!Array.isArray(row) || row.length !== 4 || !row.slice(0, 3).every(bit => bit === 0 || bit === 1)
			|| !Number.isInteger(row[3]) || row[3] < 1 || vectors.length + row[3] > 256) {
			throw new Error(`Invalid group ${index + 1}. Use [reset, valid, ready, repetitions] with bits 0 or 1 and at most 256 total cycles.`);
		}
		const [reset, valid, ready, repetitions] = row;
		if (index === 0 && !reset) throw new Error("The first group must assert reset.");
		for (let i = 0; i < repetitions; i++) {
			if (reset) {
				if (valid && ready && count) covered.add("reset priority");
				count = 0;
			} else if (valid && ready) {
				if (count === 15) covered.add("wraparound");
				count = (count + 1) % 16;
			} else if (count) {
				covered.add(valid ? "stall" : "idle");
			}
			vectors.push(`${reset}${valid}${ready}`);
		}
	}
	const missing = ["reset priority", "wraparound", "stall", "idle"].filter(item => !covered.has(item));
	if (missing.length) throw new Error(`Missing stimulus coverage: ${missing.join(", ")}. Test stalls and idle while the count is nonzero.`);
	return vectors.join("\n") + "\n";
}
