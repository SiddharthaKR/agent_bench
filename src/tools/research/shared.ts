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
