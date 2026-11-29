import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { serverEnvFromConfig } from "../scripts/bench/server_env.mjs";

describe("runner local server config", () => {
	it("reads a server configured only in the app data directory", () => {
		const temp = mkdtempSync(path.join(os.tmpdir(), "eval-config-"));
		try {
			writeFileSync(path.join(temp, "config.json"), JSON.stringify({ servers: {} }));
			const local = path.join(temp, "data", "config.local.json");
			mkdirSync(path.dirname(local), { recursive: true });
			writeFileSync(local, JSON.stringify({ servers: { isolated: { baseUrl: "http://127.0.0.1:1234/v1", model: "private-model", apiKey: "secret" } } }));
			const previous = process.env.AGENT_BENCH_CONFIG_LOCAL;
			process.env.AGENT_BENCH_CONFIG_LOCAL = local;
			try { expect(serverEnvFromConfig(temp, "isolated")).toMatchObject({ CVDP_SERVER_MODEL: "private-model", CVDP_SERVER_API_KEY: "secret" }); }
			finally { if (previous === undefined) delete process.env.AGENT_BENCH_CONFIG_LOCAL; else process.env.AGENT_BENCH_CONFIG_LOCAL = previous; }
		} finally { rmSync(temp, { recursive: true, force: true }); }
	});
});
