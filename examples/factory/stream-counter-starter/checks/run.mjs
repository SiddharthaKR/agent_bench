import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { checkPortableHdl } from "./portable-hdl.mjs";
import { compileStimulus } from "./stimulus.mjs";

const stage = process.argv[2];
if (!["baseline", "acceptance", "worker"].includes(stage)) throw new Error("Expected baseline, acceptance or worker");
const simulation = mkdtempSync(path.join(tmpdir(), "factory-counter-"));
const image = path.join(simulation, "simulation.vvp");
const worker = stage === "worker";
const top = worker ? "worker_tb" : "contract_tb";
const bench = worker ? "checks/worker_tb.sv" : "checks/contract_tb.sv";
const { rtl } = JSON.parse(readFileSync("project.json", "utf8"));
if (typeof rtl !== "string" || !/^rtl\/[\w-]+\.sv$/.test(rtl)) throw new Error("Expected one RTL module under rtl/");

function run(program, args) {
	const result = spawnSync(program, args, { cwd: simulation, encoding: "utf8", timeout: 15000 });
	if (result.error) throw result.error;
	const output = result.stdout + result.stderr;
	process.stdout.write(output);
	if (result.status !== 0) throw new Error(program + " exited with " + result.status);
	return output;
}

try {
	checkPortableHdl(readFileSync(rtl, "utf8"));
	if (worker) writeFileSync(path.join(simulation, "worker-vectors.txt"), compileStimulus(readFileSync("tb/worker_stimulus.json", "utf8")));
	run("iverilog", ["-g2012", "-s", top, "-o", image, path.resolve(rtl), path.resolve(bench)]);
	const lines = run("vvp", [image, "+" + stage]).split(/\r?\n/);
	if (!lines.includes(worker ? "FACTORY_WORKER_PASS" : "FACTORY_CONTRACT_PASS")) {
		throw new Error("Simulation ended without its success marker");
	}
} finally {
	rmSync(simulation, { recursive: true, force: true });
}
