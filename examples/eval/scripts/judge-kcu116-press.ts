import { spawnSync } from "node:child_process";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { withIcarusOnPath } from "../../../desktop/icarus-path.mjs";
import { candidateRevision } from "../../../src/factory/supervisor.ts";
import type { WorkflowRunState } from "../../../src/shared/api.ts";

const [runFile, outputDir] = process.argv.slice(2);
if (!runFile || !outputDir) throw Error("Usage: tsx examples/eval/scripts/judge-kcu116-press.ts <run.json> <output-dir>");
const { state } = JSON.parse(await readFile(runFile, "utf8")) as { state: WorkflowRunState };
const factory = state.factory;
const verified = state.verifiedCandidate;
const snapshot = factory?.promotedWorkspace;
if (!factory || !snapshot || state.status !== "done" || verified?.round !== state.round ||
	await candidateRevision(snapshot) !== factory.revision) {
	throw Error("No intact verified KCU116 snapshot");
}
for (const stepId of ["simulation", "implementation"]) {
	if (!verified.checkStepIds.includes(stepId) || !factory.checks.findLast(check =>
		check.stepId === stepId && check.round === state.round && check.revision === factory.revision)?.passed) {
		throw Error(`Missing passing ${stepId} evidence on the published revision`);
	}
}

await mkdir(outputDir, { recursive: true });
const env = withIcarusOnPath();
const bench = fileURLToPath(new URL("../fixtures/kcu116-press-judge.sv", import.meta.url));
const image = path.resolve(outputDir, "kcu116-press-judge.vvp");
const sources = ["rtl/press_counter.sv", "board/top.sv"].map(file => path.join(snapshot, file));
const compile = spawnSync(env.FACTORY_IVERILOG ?? "iverilog", ["-g2012", "-s", "kcu116_press_judge", "-o", image, ...sources, bench], {
	env, stdio: "inherit", timeout: 30_000,
});
if (compile.error || compile.status !== 0) throw compile.error ?? Error(`Icarus exited with status ${compile.status}`);
const judge = spawnSync(env.FACTORY_VVP ?? "vvp", [image], { env, encoding: "utf8", timeout: 30_000 });
if (judge.error) throw judge.error;
process.stdout.write(judge.stdout);
process.stderr.write(judge.stderr);
if (judge.status !== 0 || !judge.stdout.split(/\r?\n/).some(line => line.startsWith("INDEPENDENT_KCU116_PASS "))) {
	throw Error("The independent KCU116 judge did not pass");
}
console.log(`Verified KCU116 snapshot: ${snapshot}`);
