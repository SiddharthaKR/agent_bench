import { readFile } from "node:fs/promises";
import path from "node:path";
import { totalRequests, type RequestAttempt } from "../../../src/trace-ledger.ts";

/**
 * Totals for the evaluator's result row. Requests come from each worker's trace, so a worker that was
 * aborted or timed out before writing its summary still counts. Tool calls exist only in summaries;
 * a missing summary leaves them unknown instead of zero.
 */
export async function factoryUsage(attempts: readonly RequestAttempt[]) {
	const requests = totalRequests(attempts);
	let toolCalls = 0, toolCallsUnknown = false;
	for (const attempt of attempts) {
		const summary = attempt.traceDir ? await readFile(path.join(attempt.traceDir, "summary.json"), "utf8").then(raw => JSON.parse(raw), () => undefined) : undefined;
		if (typeof summary?.toolCalls === "number") toolCalls += summary.toolCalls; else toolCallsUnknown = true;
	}
	return { modelCalls: requests.total, tokens: requests.outputTokens ?? 0, tokensKnown: requests.outputTokens !== null, toolCalls, toolCallsUnknown, incomplete: requests.incomplete, flags: requests.flags };
}
