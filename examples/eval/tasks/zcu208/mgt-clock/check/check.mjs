import { readFileSync } from "node:fs";
const text = readFileSync("base.tcl","utf8").replace(/^\s*#[^\n]*/gm,"").replace(/\\\r?\n/g," ");
const clocks = Object.fromEntries([...text.matchAll(/set_property\s+-dict\s+\[\s*list\s+CONFIG\.FREQ_HZ\s+\{?([\d.]+)\}?\s*\]\s+\$(\w+)/g)].map(m=>[m[2],Number(m[1])]));
const ok = clocks.user_mgt_si570_clock === 125000000 && clocks.default_sysclk_c0_300mhz === 300000000 && clocks.adc1_clk === 409600000 && clocks.dac2_clk === 409600000;
console.log(ok ? "PASS" : "FAIL mgt-clock");
process.exitCode = ok ? 0 : 1;
