import { readFileSync } from "node:fs";
const text = readFileSync("build_bitstream.tcl","utf8").replace(/^\s*#[^\n]*/gm,"").replace(/\\\r?\n/g," ");
const launch = /^launch_runs\s+impl_1\s+[^\n]*-to_step\s+write_bitstream[^\n]*/m.exec(text);
const beforeLaunch = text.slice(0,launch?.index ?? 0);
const ok = /^set_property\s+STEPS\.WRITE_BITSTREAM\.ARGS\.BIN_FILE\s+\{?(?:true|1)\}?\s+\[\s*get_runs\s+impl_1\s*\]/im.test(beforeLaunch) && launch;
console.log(ok ? "PASS" : "FAIL emit-bin");
process.exitCode = ok ? 0 : 1;
