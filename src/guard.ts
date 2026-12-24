import { createHash } from "node:crypto";
import type { GuardCall, GuardVerdict } from "./types.ts";

export interface GuardOptions {
	maxRepeats?: number;
	maxBlocks?: number;
	maxCalls?: number;
	/** Refusals of the same action, path and reason before the run is stopped. */
	maxDenials?: number;
	checkTools?: string[];
}

/** What a failing check says about itself. Edited files ride along but are not part of its identity. */
export interface FailureFingerprint {
	check: string;
	time?: string;
	expected?: string;
	observed?: string;
	files: string[];
}

export function fingerprintKey(fp: FailureFingerprint): string {
	return JSON.stringify([fp.check, fp.time ?? "", fp.expected ?? "", fp.observed ?? ""]);
}

const LONG_VALUE = 200;
const MAX_CYCLE = 4;
/** GP2a: failures of one kind before bd_apply stops for the turn (the 20 live runs: no run reached a change after 6). */
const BD_STOP = 6;

/** A stable string for "the same call": tool name plus sorted args. */
export function signature(call: GuardCall): string {
	const entries = Object.keys(call.args)
		.sort()
		.map((key) => {
			const value = String(call.args[key]);
			const shown = value.length > LONG_VALUE
				? "sha256:" + createHash("sha256").update(value).digest("hex")
				: value;
			return [key, shown];
		});
	return JSON.stringify([call.name, entries]);
}

function normalizePath(value: unknown): string {
	const p = String(value ?? "").trim().replace(/\\/g, "/").replace(/^(?:\.\/)+/, "").replace(/\/{2,}/g, "/");
	return process.platform === "win32" ? p.toLowerCase() : p;
}

/** Same tool, path and reason; digits and quoted text in the reason (lines, constructs) are ignored. */
function denialKey(call: GuardCall, reason: string): string {
	const shape = reason.replace(/"[^"]*"/g, '"_"').replace(/\d+/g, "#");
	return JSON.stringify([call.name, normalizePath(call.args.path), shape]);
}

export class LoopGuard {
	private readonly maxRepeats: number;
	private readonly maxBlocks: number;
	private readonly maxCalls: number;
	private readonly history: string[] = [];
	private blockedCount = 0;
	private readonly maxDenials: number;
	private readonly denials = new Map<string, number>();
	private readonly checkTools: Set<string>;
	private failure?: { key: string; count: number; revisions: Set<string> };
	private readonly results = new Map<string, { text: string; count: number }>();
	private readonly bdKinds = new Map<string, number>();
	private bdSaved = false;

	constructor(options: GuardOptions = {}) {
		this.maxRepeats = options.maxRepeats ?? 2;
		this.maxBlocks = options.maxBlocks ?? 3;
		this.maxCalls = options.maxCalls ?? 40;
		this.maxDenials = options.maxDenials ?? 3;
		this.checkTools = new Set(options.checkTools ?? ["compile", "run_sim"]);
	}

	noteResult(call: GuardCall, ok: boolean, text: string): string | undefined {
		if (!this.checkTools.has(call.name)) return undefined;
		const previous = this.results.get(call.name);
		const count = !ok && previous?.text === text ? previous.count + 1 : !ok ? 1 : 0;
		this.results.set(call.name, { text, count });
		if (count >= 3) return "Same result 3 times. Your edits are not fixing it. Read the whole file, then rewrite it completely with write_file.";
		return undefined;
	}

	/**
	 * GP2a: bd_apply failures are counted by kind (command and error, without names and values) over the turn, so
	 * rewording a call or alternating two errors does not hide a repeat. A trial that validates resets every count.
	 * From the third of a kind the reply names it; the sixth stops bd_apply, with a final answer written from the result.
	 * SE4: bd_edit is counted the same way, and the texts name the tool that failed.
	 */
	noteBdTrial(trial: import("./types.ts").BdTrial, ja: boolean, tool = "bd_apply"): { text?: string; stop?: true } {
		if (!trial.failed) { this.bdKinds.clear(); if (trial.saved) this.bdSaved = true; return {}; }
		const kind = trial.kind ?? "";
		const count = (this.bdKinds.get(kind) ?? 0) + 1;
		this.bdKinds.set(kind, count);
		// GP3b: after a save earlier in the turn, "nothing was changed" would be false; the failed calls changed nothing.
		if (count >= BD_STOP) return { stop: true, text: this.bdSaved
			? ja
				? `同じ種類のエラー (${kind}) で ${count} 回失敗したため、このターンの ${tool} を止めました。失敗した呼び出しは何も変更していません。このターンで先に保存した変更はそのままです。最後のエラー: ${trial.last ?? ""}`
				: `${tool} was stopped for this turn after ${count} failures of the same kind (${kind}); those calls changed nothing. The change saved earlier in this turn stays. The last error: ${trial.last ?? ""}`
			: ja
				? `何も変更していません。同じ種類のエラー (${kind}) で ${count} 回失敗したため、このターンの ${tool} を止めました。最後のエラー: ${trial.last ?? ""}`
				: `Nothing was changed. ${tool} was stopped for this turn after ${count} failures of the same kind (${kind}). The last error: ${trial.last ?? ""}` };
		if (count >= 3) return { text: ja
			? `${tool} が同じ種類のエラー (${kind}) で ${count} 回失敗しました。同じ呼び出しを繰り返しても直りません。ブロックの実際のピンと設定 (bd_info, ip_pins, ip_params) を読むか、別の方法を試してください。`
			: `${tool} failed ${count} times with the same kind of error (${kind}). Sending it again will not fix it: read the block's real pins and settings (bd_info, ip_pins, ip_params) or try another way.` };
		return {};
	}

	/**
	 * Call with the fingerprint of each failing check. The count is of identical fingerprints (check, first failing time,
	 * expected and observed), whatever the output text or the file revision; a pass or any other fingerprint resets it.
	 * From the third, the reply names the failure, the number of distinct revisions and tells the model not to rewrite.
	 */
	noteFailure(fp: FailureFingerprint | undefined, revision: string, passed = false): string | undefined {
		if (!fp || passed) { this.failure = undefined; return undefined; }
		const key = fingerprintKey(fp);
		if (this.failure?.key !== key) this.failure = { key, count: 0, revisions: new Set() };
		this.failure.count++;
		this.failure.revisions.add(revision);
		if (this.failure.count < 3) return undefined;
		const seen = [fp.time && `at ${fp.time}`, fp.expected !== undefined && `expected ${fp.expected}`, fp.observed !== undefined && `got ${fp.observed}`].filter(Boolean).join(", ");
		return `Same failure ${this.failure.count} times across ${this.failure.revisions.size} edits: ${fp.check}${seen ? ` (${seen})` : ""}. Do not rewrite the design again. Look at the waveform and the testbench around the first failing time, then decide whether the design or the testbench is wrong.`;
	}

	/**
	 * Call when an edit was refused by policy. Refusals are counted by tool, path and reason,
	 * whatever the payload text, so rewording the same wrong write does not reset the count.
	 * At the limit the reply is redirected to `permitted`; one more refusal ends the run.
	 */
	noteDenial(call: GuardCall, reason: string, permitted = ""): { text?: string; stop: boolean } {
		const key = denialKey(call, reason);
		const count = (this.denials.get(key) ?? 0) + 1;
		this.denials.set(key, count);
		const where = permitted ? ` ${permitted}` : "";
		if (count > this.maxDenials) {
			this.blockedCount++;
			return { stop: true, text: `Stopped: ${call.name} on ${normalizePath(call.args.path)} was refused ${count} times for the same reason (${reason.split("\n")[0]}).${where}` };
		}
		if (count === this.maxDenials) {
			return { stop: false, text: `Refused ${count} times for the same reason, whatever the file text. Do not retry this call.${where} One more refusal ends the run.` };
		}
		return { stop: false };
	}

	/** A successful edit of a path clears its refusal counts, so a corrected call is never penalised. */
	clearDenials(path: unknown): void {
		const where = normalizePath(path);
		for (const key of [...this.denials.keys()]) if (JSON.parse(key)[1] === where) this.denials.delete(key);
	}

	/** Call BEFORE running a tool. Records the call when it is allowed. */
	check(call: GuardCall): GuardVerdict {
		if (this.history.length >= this.maxCalls) {
			return { allow: false, reason: `Stopped: the limit of ${this.maxCalls} tool calls was reached.`, stop: true };
		}

		const sig = signature(call);
		const reason = this.repeatReason(sig);
		if (reason === undefined) {
			this.history.push(sig);
			return { allow: true };
		}

		this.blockedCount++;
		if (this.blockedCount >= this.maxBlocks) {
			return {
				allow: false,
				reason: `Stopped: blocked ${this.maxBlocks} times for repeating the same steps.`,
				stop: true,
			};
		}
		return { allow: false, reason, stop: false };
	}

	/** Number of calls that were allowed so far. */
	get allowed(): number {
		return this.history.length;
	}

	/** Number of calls that were blocked so far. */
	get blocked(): number {
		return this.blockedCount;
	}

	private repeatReason(sig: string): string | undefined {
		const seq = [...this.history, sig];

		// Same call again and again in a row.
		const recent = this.history.slice(-this.maxRepeats);
		if (recent.length === this.maxRepeats && recent.every((s) => s === sig)) {
			return `Blocked: you made this exact call ${this.maxRepeats} times in a row and nothing changed. Do something different.`;
		}

		// A block of L different steps repeated three times in a row.
		for (let len = 2; len <= MAX_CYCLE; len++) {
			const span = 3 * len;
			if (seq.length < span) continue;
			const start = seq.length - span;
			const first = seq.slice(start, start + len);
			const second = seq.slice(start + len, start + 2 * len);
			const third = seq.slice(start + 2 * len);
			if (first.every((s) => s === first[0])) continue; // single repeated call: covered above
			if (sameBlock(first, second) && sameBlock(second, third)) {
				return `Blocked: you are repeating the same ${len} steps in a loop. Do something different.`;
			}
		}
		return undefined;
	}
}

function sameBlock(a: string[], b: string[]): boolean {
	return a.length === b.length && a.every((s, i) => s === b[i]);
}
