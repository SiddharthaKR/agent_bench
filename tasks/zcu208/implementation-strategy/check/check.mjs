import { readFileSync } from "node:fs";
const text = readFileSync("build_bitstream.tcl","utf8").replace(/^\s*#[^\n]*/gm,"").replace(/\\\r?\n/g," ");
const launch = /^launch_runs\s+impl_1\s+[^\n]*-to_step\s+write_bitstream[^\n]*/m.exec(text);
const beforeLaunch = text.slice(0,launch?.index ?? 0);
const ok = /^set_property\s+strategy\s+["{]?Performance_Explore["}]?\s+\[\s*get_runs\s+impl_1\s*\]/m.test(beforeLaunch) && launch && /^wait_on_run\s+impl_1\b/m.test(text.slice(launch.index));
console.log(ok ? "PASS" : "FAIL implementation-strategy");
process.exitCode = ok ? 0 : 1;
