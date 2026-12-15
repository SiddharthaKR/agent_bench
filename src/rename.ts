import { rename } from "node:fs/promises";

const TRANSIENT_RENAME = new Set(["EPERM", "EACCES", "EBUSY"]);
/** Retry transient Windows file locks without blocking readers on the event loop. */
export async function renameWithRetry(from: string, to: string, io: { rename?: (a: string, b: string) => Promise<void>; sleep?: (ms: number) => Promise<void> } = {}): Promise<void> {
	const move = io.rename ?? rename;
	const sleep = io.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)));
	for (let attempt = 0; ; attempt++) {
		try { return await move(from, to); } catch (e) {
			if (attempt >= 4 || !TRANSIENT_RENAME.has((e as NodeJS.ErrnoException).code ?? "")) throw e;
			await sleep(50 * 2 ** attempt);
		}
	}
}
