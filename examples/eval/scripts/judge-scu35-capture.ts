import { spawnSync } from "node:child_process";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { withIcarusOnPath } from "../../../desktop/icarus-path.mjs";
import { candidateRevision } from "../../../src/factory/supervisor.ts";
import type { WorkflowRunState } from "../../../src/shared/api.ts";

const [runFile, outputDir] = process.argv.slice(2);
if (!runFile || !outputDir) throw Error("Usage: tsx examples/eval/scripts/judge-scu35-capture.ts <run.json> <output-dir>");
const { state } = JSON.parse(await readFile(runFile, "utf8")) as { state: WorkflowRunState };
const snapshot = state.factory?.promotedWorkspace;
const verified = state.verifiedCandidate;
if (state.status !== "done" || !snapshot || !verified || await candidateRevision(snapshot) !== state.factory?.revision) {
	throw Error("The run has no intact verified snapshot");
}

const expectedChecks = ["capture_regression", "board_simulation", "implementation"];
if (verified.round !== state.round || expectedChecks.some(stepId => !state.factory?.checks.some(check =>
	check.stepId === stepId && check.round === state.round && check.revision === state.factory?.revision && check.passed))) {
	throw Error("Simulation and implementation evidence must match the snapshot and final round");
}

const judgeDir = path.resolve(outputDir);
await mkdir(judgeDir, { recursive: true });
const env = withIcarusOnPath();
const bench = fileURLToPath(new URL("../fixtures/scu35-capture-judge.sv", import.meta.url));
const rtl = path.join(snapshot, "rtl", "stream_capture.sv");

function run(command: string, args: string[]) {
	const result = spawnSync(command, args, { env, stdio: "inherit", timeout: 30_000 });
	if (result.error) throw result.error;
	if (result.status !== 0) throw Error(`${command} exited with status ${result.status}`);
}

function simulate(top: string, sources: string[]) {
	const image = path.join(judgeDir, top + ".vvp");
	run(env.FACTORY_IVERILOG ?? "iverilog", ["-g2012", "-s", top, "-o", image, ...sources, bench]);
	run(env.FACTORY_VVP ?? "vvp", [image]);
}

simulate("scu35_capture_judge", [rtl]);
simulate("scu35_board_judge", [rtl, path.join(snapshot, "rtl", "stream_counter.sv"), path.join(snapshot, "scu35", "top.sv")]);
console.log(`Verified SCU35 snapshot: ${snapshot}`);
