import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { attachEvalRunSaver } from "../src/eval-run-store.ts";
import type { EvalEvent, EvalRunHandle, EvalRunState } from "../src/eval-types.ts";

it("records the run's seconds per problem in the saved run", async () => {
	const runsDir = await mkdtemp(path.join(tmpdir(), "eval-store-"));
	try {
		let listener: ((event: EvalEvent) => void) | undefined;
		const run = { id: "r1", events: [], subscribe: (next: (event: EvalEvent) => void) => { listener = next; return () => {}; }, start() {}, stop() {} } as unknown as EvalRunHandle;
		const saver = attachEvalRunSaver(runsDir, { workflowId: "w", workflowName: "W", server: "office", repeats: 1, secondsPerProblem: 300 }, run);
		const state: EvalRunState = { status: "done", folder: runsDir, judges: [], problems: [] };
		listener?.({ type: "eval", state });
		saver.flush();
		const saved = JSON.parse(await readFile(path.join(runsDir, "eval-runs", "r1", "run.json"), "utf8")) as { secondsPerProblem?: number };
		expect(saved.secondsPerProblem).toBe(300);
		saver.unsubscribe();
	} finally {
		await rm(runsDir, { recursive: true, force: true });
	}
});
