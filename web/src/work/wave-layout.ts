export interface Sample { time: number; value: string }
export function timeX(time: number, from: number, to: number, width: number) {
	return (time - from) * width / (to - from || 1);
}
export function boxes(samples: Sample[], from: number, to: number) {
	return samples.flatMap((s, i) => {
		const start = Math.max(from, s.time), end = Math.min(to, samples[i + 1]?.time ?? to);
		return end > start ? [{ start, end, value: s.value }] : [];
	});
}

