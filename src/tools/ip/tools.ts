import type { ToolSpec } from "../../types.ts";
import { ipParams, ipPins, ipSearch } from "./catalog.ts";

export function ipTools(root?: string): ToolSpec[] {
	return [
		{
			name: "ip_search", summary: "Find installed Vivado IP by name, display name or description.",
			args: [{ name: "query", type: "string", required: true, help: "IP name or search words" }],
			async run(args) { return { ok: true, text: ipSearch(String(args.query), root) }; },
		},
		{
			name: "ip_pins", summary: "List interfaces, standalone pins and their conditions for installed Vivado IP.",
			args: [
				{ name: "name", type: "string", required: true, help: "IP name" },
				{ name: "version", type: "string", required: false, help: "IP version, such as 7.1" },
			],
			async run(args) { return { ok: true, text: ipPins(String(args.name), args.version?.toString(), root) }; },
		},
		{
			name: "ip_params", summary: "List a page of installed IP parameters and catalog defaults.",
			args: [
				{ name: "name", type: "string", required: true, help: "IP name" },
				{ name: "filter", type: "string", required: false, help: "Part of a parameter name" },
				{ name: "offset", type: "number", required: false, help: "Zero-based starting offset" },
				{ name: "limit", type: "number", required: false, help: "Page size (1 to 50)" },
			],
			async run(args, ctx) {
				return { ok: true, text: ipParams(String(args.name), args.filter?.toString(), Number(args.offset ?? 0), Number(args.limit ?? 20), root, ctx?.ja === true) };
			},
		},
	];
}
