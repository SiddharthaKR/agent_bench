import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execute = promisify(execFile);

/** A fixed-text prefilter is safe only when it cannot omit a JS-regex match. Other patterns use TypeScript. */
export function ripgrepNeedle(pattern: string, literal: boolean, ignoreCase: boolean): string | undefined {
	// JS case folding, malformed UTF-8 replacement and surrogate matching differ from rg's byte/Unicode rules.
	if (ignoreCase || /[\r\n\ufffd\uD800-\uDFFF]/.test(pattern)) return undefined;
	if (literal) return pattern;
	try { new RegExp(pattern); } catch { return pattern; }
	return /[.*+?^${}()|[\]\\]/.test(pattern) ? undefined : pattern;
}

/** Optional acceleration only. Failure, timeout or unrecognized output asks the caller to use its TS scanner. */
export async function ripgrepCandidates(files: readonly string[], needle: string, options: { cwd: string; deadline: number; signal?: AbortSignal; executable?: string }): Promise<Set<string> | undefined> {
	const matches = new Set<string>();
	const allowed = new Set(files);
	// Reserve most of the shared search deadline for fallback, even across many Windows argv batches.
	const deadline = Math.min(options.deadline, Date.now() + 2000);
	// Keep argv below Windows' command-line limit, including quotes and executable/flags. No shell is involved.
	const batches: string[][] = [];
	let batch: string[] = [], length = 0;
	for (const file of files) {
		if (length + file.length + 3 > 12000 && batch.length) { batches.push(batch); batch = []; length = 0; }
		batch.push(file); length += file.length + 3;
	}
	if (batch.length) batches.push(batch);
	for (const paths of batches) {
		const remaining = deadline - Date.now();
		if (remaining <= 100 || options.signal?.aborted) return undefined;
		let stdout: string;
		try {
			const result = await execute(options.executable ?? process.env.AGENT_BENCH_RG ?? "rg", [
				"--no-config", "--no-ignore", "--hidden", "--text", "--encoding", "none", "--max-filesize", "1M", "--fixed-strings", "--files-with-matches", "--null", "--", needle, ...paths,
			], { cwd: options.cwd, windowsHide: true, encoding: "utf8", maxBuffer: 1024 * 1024, timeout: Math.min(2000, remaining - 100), signal: options.signal });
			if (result.stderr.trim()) return undefined;
			stdout = result.stdout;
		} catch (error) {
			// rg exit 1 means a complete search with no match; every other error falls back.
			const failed = error as { code?: unknown; stdout?: string; stderr?: string };
			if (failed.code !== 1 || failed.stderr?.trim() || failed.stdout) return undefined;
			continue;
		}
		if (stdout && !stdout.endsWith("\0")) return undefined;
		for (const raw of stdout.split("\0").filter(Boolean)) {
			const file = raw.replace(/\\/g, "/");
			if (!allowed.has(file)) return undefined;
			matches.add(file);
		}
	}
	return matches;
}
