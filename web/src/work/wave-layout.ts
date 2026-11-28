// Pure layout math for the Wave tab SVG: maps simulation time to X coordinates and clips sample intervals into boxes.

export interface Sample {
	time: number;
	value: string;
}

/** Map a simulation timestamp onto `[0, width]` for the visible `[from, to]` span. */
export function timeX(time: number, from: number, to: number, width: number): number {
	return ((time - from) * width) / (to - from || 1);
}

/** Convert timestamped signal samples into clipped `[start, end)` intervals for SVG rendering. */
export function boxes(samples: Sample[], from: number, to: number) {
	return samples.flatMap((sample, index) => {
		const start = Math.max(from, sample.time);
		const end = Math.min(to, samples[index + 1]?.time ?? to);
		return end > start ? [{ start, end, value: sample.value }] : [];
	});
}
