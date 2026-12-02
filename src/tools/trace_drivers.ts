import type { ToolSpec } from "../types.ts";
import { formatDriverTrace, traceRtlDrivers } from "../rtl/trace-drivers.ts";

export const traceDrivers: ToolSpec = {
	name: "trace_drivers",
	summary: "Trace recognized Verilog/SystemVerilog assignments backward from one signal, with files and lines. Best effort, not a complete elaborated netlist.",
	args: [
		{ name: "signal", type: "string", required: true, help: "signal name, optionally scope.signal" },
		{ name: "depth", type: "number", required: false, help: "recursive driver depth, 0-5; default 2" },
	],
	async run(args, ctx) {
		const rawDepth = args.depth === undefined ? 2 : Number(args.depth);
		if (!Number.isFinite(rawDepth) || !Number.isInteger(rawDepth) || rawDepth < 0 || rawDepth > 5) return { ok: false, text: "depth must be an integer from 0 to 5." };
		const trace = await traceRtlDrivers(ctx.workspace, String(args.signal ?? ""), rawDepth);
		return { ok: trace.drivers.length > 0, text: formatDriverTrace(trace) };
	},
};
