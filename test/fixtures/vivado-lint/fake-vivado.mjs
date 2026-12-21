// Instrumented fake Vivado for lint tests: records its arguments and the Tcl it was given, then replays a real
// Vivado 2025.2 lint transcript (FAKE_VIVADO_TRANSCRIPT) with {XPRDIR} set to the project folder it was passed.
import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";
const args = process.argv.slice(2);
const tcl = readFileSync(args[args.indexOf("-source") + 1], "utf8");
appendFileSync(process.env.FAKE_VIVADO_LOG, JSON.stringify({ args, tcl }) + "\n");
const xpr = args[args.indexOf("-tclargs") + 1];
process.stdout.write(readFileSync(process.env.FAKE_VIVADO_TRANSCRIPT, "utf8").replaceAll("{XPRDIR}", path.dirname(xpr).replace(/\\/g, "/")));
