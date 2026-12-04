import { readFileSync } from "node:fs";
const text = readFileSync("build_bitstream.tcl","utf8").replace(/^\s*#[^\n]*/gm,"").replace(/\\\r?\n/g," ");
const launch = /^launch_runs\s+impl_1\s+[^\n]*-to_step\s+write_bitstream[^\n]*/m.exec(text);
const beforeLaunch = text.slice(0,launch?.index ?? 0);
const jobs = launch && /-jobs\s+\$(\w+)/.exec(launch[0])?.[1];
const ok = jobs && beforeLaunch.includes("info exists ::env(BUILD_JOBS)") && new RegExp("^set\\s+"+jobs+"\\s+4\\b","m").test(beforeLaunch) && new RegExp("set\\s+"+jobs+"\\s+\\$::env\\(BUILD_JOBS\\)").test(beforeLaunch);
console.log(ok ? "PASS" : "FAIL build-jobs");
process.exitCode = ok ? 0 : 1;
