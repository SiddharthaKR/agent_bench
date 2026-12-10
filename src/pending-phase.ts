/**
 * A gate that stands in for a later phase prints this marker first, then exits nonzero. The workflow runner ends the
 * run as blocked at that step instead of sending the generators back to retry a check that cannot pass yet.
 * Line format: `<marker> <phase> <gate name>`. A blocked run is never a pass.
 */
export const PENDING_PHASE_MARKER = "AGENT_BENCH_PENDING_PHASE";

export function parsePendingPhase(lines: readonly string[]): { phase: string; gate: string } | undefined {
	for (const line of lines) {
		const m = new RegExp(`^${PENDING_PHASE_MARKER}\\s+(\\S+)\\s+(\\S+)`).exec(line);
		if (m) return { phase: m[1]!, gate: m[2]! };
	}
	return undefined;
}
