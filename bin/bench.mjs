#!/usr/bin/env node
// Starts the `bench` terminal chat. Plain Node plus the repo's own tsx; no Electron needed.
import path from "node:path";

async function run() {
	const args = process.argv.slice(2);
	if (args.length === 1 && !args[0].startsWith("-")) {
		const { AGENT_BENCH_URL: url, AGENT_BENCH_TERMINAL_ID: id } = process.env;
		if (!url || !id) throw new Error("Open a folder by running bench . in the Agent Bench terminal.");
		const folder = path.resolve(args[0]);
		const response = await fetch(new URL(`/api/pty/${encodeURIComponent(id)}/open-folder`, url), {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ folder }),
			signal: AbortSignal.timeout(5000),
		});
		if (!response.ok) {
			const data = await response.json().catch(() => ({}));
			throw new Error(data.error ?? `Agent Bench returned ${response.status}.`);
		}
		return;
	}
	const { register } = await import("tsx/esm/api");
	register();
	const { main } = await import("../src/bench.ts");
	await main();
}

run().catch((error) => {
	console.error(error instanceof Error ? error.message : String(error));
	process.exit(2);
});
