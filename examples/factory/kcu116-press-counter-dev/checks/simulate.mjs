import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { checkPortableHdl } from "./portable-hdl.mjs";

const mode = process.argv[2];
if (mode !== undefined && mode !== "core") throw Error("Use core or omit the mode to check the complete design");
const sources = mode === "core" ? ["rtl/press_counter.sv"] : ["rtl/press_counter.sv", "board/top.sv"];
for (const file of sources) checkPortableHdl(readFileSync(file, "utf8"));
const build = path.resolve("runs/simulation");
mkdirSync(build, { recursive: true });

function run(command, args) {
	const result = spawnSync(command, args, { stdio: "inherit", timeout: 20_000 });
	if (result.error) throw result.error;
	if (result.status !== 0) process.exit(result.status ?? 1);
}

const iverilog = process.env.FACTORY_IVERILOG ?? "iverilog";
const vvp = process.env.FACTORY_VVP ?? "vvp";
for (const top of mode === "core" ? ["press_tb"] : ["press_tb", "board_tb"]) {
	const image = path.join(build, top + ".vvp");
	if (top === "press_tb") rmSync(path.join(build, "core.vcd"), { force: true });
	run(iverilog, ["-g2012", "-s", top, "-o", image, ...sources, `checks/${top}.sv`]);
	run(vvp, [image]);
}
