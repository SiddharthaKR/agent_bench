import { expect, it } from "vitest";
import path from "node:path";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import { loadAgent } from "../src/agent.ts";
import { loadConfig } from "../src/config.ts";

it("uses the local Vivado root over the shared setting", async () => {
	const dir = await mkdtemp(path.join(os.tmpdir(), "ip-config-"));
	try {
		await writeFile(path.join(dir, "config.json"), JSON.stringify({ servers: {}, commands: {}, vivado: { root: "shared" } }));
		expect((await loadConfig(dir)).vivado?.root).toBe("shared");
		await writeFile(path.join(dir, "config.local.json"), JSON.stringify({ vivado: { root: "local" } }));
		expect((await loadConfig(dir)).vivado?.root).toBe("local");
	} finally { await rm(dir, { recursive: true, force: true }); }
});

it("provides the FPGA agent with three selectable tools bound to the configured install", async () => {
	const { specs } = await loadAgent(path.resolve("agents/fpga"), { vivadoRoot: path.resolve("test/fixtures/vivado") });
	const ip = specs.filter(spec => spec.name.startsWith("ip_"));
	expect(ip.map(spec => spec.name).sort()).toEqual(["ip_params", "ip_pins", "ip_search"]);
	for (const tool of ip) {
		const output = await tool.run({ query: "axi_dma", name: "axi_dma" }, {} as never);
		expect(output.text).toContain("xilinx.com:ip:axi_dma");
	}
});
