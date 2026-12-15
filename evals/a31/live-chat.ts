// One live Work-chat run with the opt-in cocotb agent against the local model. Holds runs/.local-model.lock.
//   npx tsx evals/a31/live-chat.ts --out evals/a31/work/chat1
import { cpSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadConfig } from "../../src/config.ts";
import { createSession } from "../../src/session.ts";
import { realExec } from "../../src/tools/index.ts";
import { withModelLock } from "./driver.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const { values } = parseArgs({ options: { out: { type: "string" }, case: { type: "string" } } });
const out = resolve(values.out ?? join(import.meta.dirname, "work", "chat1"));
const ws = join(out, "ws");
mkdirSync(ws, { recursive: true });
cpSync(join(ROOT, "evals/a31/cases", values.case ?? "c3-divider-off-by-one", "led_pattern.sv"), join(ws, "led_pattern.sv"));
writeFileSync(join(ws, "SPEC.md"), (await import("node:fs")).readFileSync(join(ROOT, "examples/autonomous/led-pattern/SPEC.md"), "utf8").split("## Board top")[0]!);
const config = await loadConfig(ROOT);
const task = "Write a testbench for led_pattern.sv (spec in SPEC.md) using cocotb, run it with cocotb_sim, and fix the RTL if it fails. Report the actual simulation result.";

await withModelLock("a31-live-chat", async () => {
	const session = await createSession({ id: "a31-chat", agentDir: join(ROOT, "agents/fpga-cocotb"), workspace: ws, server: config.servers.local12!, serverName: "local12", commands: config.commands, runsDir: join(out, "runs"), askFirst: false, yolo: true, exec: realExec });
	let worked = false;
	const done = new Promise<void>((resolveDone) => {
		const on = (e: { type: string; state?: string }) => { if (e.type !== "status") return; if (e.state !== "idle") worked = true; else if (worked) resolveDone(); };
		session.events.forEach(on); session.subscribe(on);
		setTimeout(resolveDone, 600_000);
	});
	session.send(task);
	await done;
	writeFileSync(join(out, "events.json"), JSON.stringify(session.events, null, "\t"));
	console.log("trace:", join(out, "runs", readdirSync(join(out, "runs"))[0] ?? ""));
});
