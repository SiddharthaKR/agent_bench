#!/usr/bin/env node
// Starts the `bench` terminal chat. Plain Node plus the repo's own tsx; no Electron needed.
import { register } from "tsx/esm/api";

register();
const { main } = await import("../src/bench.ts");
main().catch((error) => {
	console.error(error instanceof Error ? error.message : String(error));
	process.exit(2);
});
