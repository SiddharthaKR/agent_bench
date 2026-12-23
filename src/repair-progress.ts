/**
 * TB-R5: bound repairs that make no progress. In h0 (c493466b-s1 and earlier rounds) t03 and t05 ran up to 13
 * simulations after their best result, mostly compile errors, until the call or time limit; replayed over the 20 h0
 * tasks that simulated, a stop after 3 repairs without progress ends 10 runs early and none of them was graded a pass.
 *
 * A repair is a simulation after an applied edit; a rerun with nothing edited is not one (and does not reset the
 * count). Progress is a better result than the best so far for the same files: compile error, timeout or a run with
 * no checks < a run with failures < a pass, and within failures more passing checks. Going back to the best is not
 * progress, so cosmetic edits do not reset the count, and a stimulus-only draft (no checks) never counts as progress.
 * After the limit, the next answer is written without tools and reports what still fails.
 */
import type { SimOutcome } from "./shared/api.ts";

export const MAX_REPAIRS_WITHOUT_PROGRESS = 3;

const rank = (status: SimOutcome["status"]) => status === "passed" ? 2 : status === "failed" ? 1 : 0;
const describe = (status: SimOutcome["status"], checks: number) => status === "passed" ? `passed with ${checks} checks` : status === "failed" ? `failed with ${checks} passing checks` : status;

export class RepairProgress {
	private readonly best = new Map<string, { value: number; text: string }>();
	private readonly stalled = new Map<string, number>();
	private last = new Map<string, string>();

	/** Returns the stop reason once the limit of repairs without progress is reached, else undefined. */
	note(files: readonly string[], outcome: SimOutcome | undefined, edited: boolean, diagnostic: string, ja: boolean): string | undefined {
		if (!outcome || outcome.status === "unavailable") return undefined;
		const key = [...files].sort().join(" ");
		const value = rank(outcome.status) * 1e6 + (outcome.status === "failed" || outcome.status === "passed" ? outcome.checks ?? 0 : 0);
		const best = this.best.get(key);
		// The last useful diagnostic: what the most recent failing run said, first lines only.
		if (outcome.status !== "passed" && diagnostic.trim()) this.last.set(key, diagnostic.split("\n").filter((line) => line.trim()).slice(0, 4).join("\n"));
		if (!best || value > best.value) {
			this.best.set(key, { value, text: describe(outcome.status, outcome.checks ?? 0) });
			this.stalled.set(key, 0);
			return undefined;
		}
		if (!edited) return undefined;
		const count = (this.stalled.get(key) ?? 0) + 1;
		this.stalled.set(key, count);
		if (count < MAX_REPAIRS_WITHOUT_PROGRESS || outcome.status === "passed") return undefined;
		const last = this.last.get(key);
		return ja
			? `${count} 回修正しても ${files.join(" ")} のシミュレーションは良くなっていません (これまでの最良: ${best.text})。ここで止めます。直っていないこと、まだ失敗している内容、次に確かめるべきことを報告してください。直ったとは書かないでください。${last ? `\n最後の診断:\n${last}` : ""}`
			: `Stopped: ${count} repairs in a row did not improve the simulation of ${files.join(" ")} (best so far: ${best.text}). Report that it is not fixed, what still fails and what to check next; do not claim it works.${last ? `\nLast diagnostic:\n${last}` : ""}`;
	}
}
