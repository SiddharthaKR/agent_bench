import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { buildRunRecord, type RunRecord, type RunRecordInput } from "../../../src/run-record.ts";

const INFRASTRUCTURE = /ECONNREFUSED|ECONNRESET|EADDRINUSE|ENOTFOUND|fetch failed|socket hang up|server (?:is )?(?:down|unreachable)/i;

/**
 * Why a trial was lost to infrastructure. A trusted publication failure can occur even after a model answered.
 * A model connection failure counts only when the server never answered.
 */
export function infrastructureLoss(traceDirs: readonly (string | undefined)[], promotionFailure?: string): string | undefined {
	if (promotionFailure) return promotionFailure;
	let requests = 0, responses = 0, loss: string | undefined;
	for (const dir of traceDirs) {
		const file = dir ? path.join(dir, "trace.jsonl") : "";
		if (!file || !existsSync(file)) continue;
		for (const line of readFileSync(file, "utf8").split("\n")) {
			if (!line.trim()) continue;
			let event: Record<string, unknown>;
			try { event = JSON.parse(line); } catch { continue; }
			if (event.type === "request") requests++;
			else if (event.type === "response") responses++;
			else if (event.type === "model_error" && INFRASTRUCTURE.test(String(event.error ?? event.reason ?? ""))) loss ??= String(event.error ?? event.reason).slice(0, 120);
		}
	}
	return requests > 0 && responses === 0 ? loss : undefined;
}

export interface TrialResult { verdict: string; text: string; [key: string]: unknown }

/**
 * One trial's outcome from one place. The saved run record, the result row's verdict and pass fields, the results.tsv
 * verdict and the paired report all follow `record.verdict`, so none of them can say solved while another says failed.
 */
export function finalizeTrial(recordInput: RunRecordInput, result: TrialResult): { record: RunRecord; verdict: string; pass: boolean; verified: boolean; text: string } {
	const record = buildRunRecord(recordInput);
	const verified = record.verdict.verified;
	const withheld = result.verdict === "PASS" && !verified;
	return {
		record, verified,
		verdict: withheld ? "FAIL" : result.verdict,
		pass: verified && result.verdict === "PASS",
		text: withheld ? `UNVERIFIED: ${record.verdict.reasons.join("; ") || "required evidence is missing"}\n${result.text}` : result.text,
	};
}
