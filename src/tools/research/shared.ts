export const MAX_RESEARCH_HITS = 5;
export const MAX_HIT_CHARS = 500;

export function isHttpUrl(raw: string): boolean {
	try {
		const url = new URL(raw);
		return url.protocol === "http:" || url.protocol === "https:";
	} catch {
		return false;
	}
}

export function combineSignals(timeoutMs: number, callerSignal?: AbortSignal): AbortSignal {
	const timeout = AbortSignal.timeout(timeoutMs);
	if (!callerSignal) return timeout;
	return AbortSignal.any([timeout, callerSignal]);
}

export function isTimeoutError(error: unknown): boolean {
	return error instanceof Error && (error.name === "TimeoutError" || /timed?\s*out/i.test(error.message));
}

export function clipHit(text: string, maxChars = MAX_HIT_CHARS): string {
	const clean = text.replace(/\s+/g, " ").trim();
	if (clean.length <= maxChars) return clean;
	return `${clean.slice(0, Math.max(0, maxChars - 1))}…`;
}

/** Told to the model whenever a research request could not run, so it does not answer from memory as if it had searched. */
export const NOT_SEARCHED = "The request did not run. Tell the user it failed; do not present remembered facts as search results.";

/** Node's fetch says only "fetch failed"; the reason (refused, DNS, timeout, certificate) is in error.cause. */
export function describeFetchError(error: unknown): string {
	const err = error as Error & { cause?: { code?: string; message?: string; address?: string; port?: number; hostname?: string } };
	const cause = err?.cause;
	if (!cause) return err?.message ?? String(error);
	const where = cause.address ? `${cause.address}${cause.port ? `:${cause.port}` : ""}` : cause.hostname ?? "";
	const detail = [cause.code, where].filter(Boolean).join(" ") || cause.message || "";
	return detail ? `${err.message} (${detail})` : err.message;
}
