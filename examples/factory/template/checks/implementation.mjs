// Generic Vivado batch driver. Set the tool path with FACTORY_VIVADO.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

if (/<PART>|<TOP>/.test(readFileSync("checks/build.tcl", "utf8"))) {
	console.log("ERROR: checks/build.tcl still contains <PART> or <TOP>. Set the FPGA part, top module and clock period first.");
	process.exit(1);
}
const build = path.resolve(process.env.FACTORY_BUILD_DIR ?? "runs/vivado");
mkdirSync(build, { recursive: true });
const vivado = process.env.FACTORY_VIVADO ?? "vivado";
const args = ["-mode", "batch", "-source", path.resolve("checks/build.tcl")];
const batch = process.platform === "win32" && /\.bat$/i.test(vivado);
const command = batch ? "cmd.exe" : vivado;
const commandArgs = batch ? ["/d", "/s", "/c", `"${[vivado, ...args].map(arg => `"${arg}"`).join(" ")}"`] : args;
const result = spawnSync(command, commandArgs, { cwd: build, encoding: "utf8", maxBuffer: 16 * 1024 * 1024, windowsVerbatimArguments: batch });
if (result.error) throw result.error;
process.stdout.write(result.stdout);
process.stderr.write(result.stderr);
if (result.status !== 0) process.exitCode = result.status ?? 1;
else if (!result.stdout.split(/\r?\n/).includes("FACTORY_IMPLEMENTATION_PASS")) {
	throw Error("Vivado exited without reaching the checked implementation result");
}
