import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

const first = process.platform === "win32" ? "C:/iverilog/bin/" : "";
const iverilog = process.env.FACTORY_IVERILOG ?? first + "iverilog";
const vvp = process.env.FACTORY_VVP ?? first + "vvp";
const build = path.resolve("runs/simulation");
const mode = process.argv[2];
if (mode !== "capture" && mode !== "board") throw Error("Use capture or board");
const sources = ["rtl/stream_capture.sv"];
if (mode === "board") sources.push("rtl/stream_counter.sv", "scu35/top.sv");

// The fixture only needs standalone RTL and ordinary elaboration functions.
for (const file of sources) {
	const source = readFileSync(file, "utf8");
	if (/[\x60\\]|\b(?:import|export|program|bind|force|release)\b/.test(source) ||
		[...source.matchAll(/\$[\w$]+/g)].some(([name]) => !["$clog2", "$bits", "$signed", "$unsigned"].includes(name))) {
		throw Error(`Unsupported simulator construct in ${file}`);
	}
}
mkdirSync(build, { recursive: true });

function run(command, args) {
	const result = spawnSync(command, args, { stdio: "inherit", timeout: 20_000 });
	if (result.error) throw result.error;
	if (result.status !== 0) process.exit(result.status ?? 1);
}

function simulate(top, options = []) {
	const image = path.join(build, `${top}.vvp`);
	run(iverilog, ["-g2012", "-s", top, ...options, "-o", image, ...sources, `checks/${top}.sv`]);
	run(vvp, [image]);
}

if (mode === "capture") simulate("capture_tb");
else simulate("board_tb");
