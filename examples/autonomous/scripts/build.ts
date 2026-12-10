// Install the A5 build gates (generated XDC, batch Vivado Tcl, gate driver) into a run whose A3 checks are frozen, or run one gate.
//   npx tsx examples/autonomous/scripts/build.ts --run runs/autonomous/led-pattern-001 --install [--xdc <scripted file>]
//   npx tsx examples/autonomous/scripts/build.ts --run <run folder> --gate synth|impl|timing|bitstream
// --install derives the build spec from approved facts and the plan, generates (or accepts) the XDC, judges it, then freezes the gates with
// the checks. --gate runs one frozen gate in the workspace; `synth` starts Vivado when no build exists for the current sources.
// Exit codes: 0 ok, 2 usage, 3 rejected or blocked or gate failed.
import { parseArgs } from "node:util";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { installBuild } from "../../../src/autonomous/build.ts";

const { values } = parseArgs({ options: { run: { type: "string" }, install: { type: "boolean" }, xdc: { type: "string" }, gate: { type: "string" } } });
if (!values.run || [values.install, values.gate].filter(Boolean).length !== 1) {
	console.error("Usage: build.ts --run <run folder> (--install [--xdc file] | --gate synth|impl|timing|bitstream)");
	process.exit(2);
}
const runDir = path.resolve(values.run);
if (values.install) {
	const r = await installBuild({ runDir, xdcFile: values.xdc });
	if (r.status !== "installed") { console.log(`${r.status.toUpperCase()}: ${r.message}`); for (const p of r.problems) console.log(`  ${p}`); for (const v of r.violations) console.log(`  ${v.kind} ${v.path}: ${v.detail}`); process.exit(3); }
	console.log("Installed. Replaced commands:");
	for (const x of r.replaced) console.log(`  ${x.gate}: ${x.from} -> ${x.to}`);
	console.log(`Command: ${r.command}`);
} else {
	const res = spawnSync(process.execPath, ["checks/impl_gate.mjs", values.gate!], { cwd: path.join(runDir, "workspace"), stdio: "inherit" });
	process.exit(res.status === 0 ? 0 : 3);
}
