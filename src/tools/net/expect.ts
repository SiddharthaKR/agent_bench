import type { NetCaptureFlow, NetExpectResult, NetExpectRuleResult, NetResult } from "../../shared/net.ts";
import type { ToolSpec } from "../../types.ts";
import { capLines, lookupNetResult, nextNetId, storeNetResult, type NetToolContext } from "./shared.ts";

type CmpOp = ">=" | "<=" | ">" | "<" | "==" | "!=";

function compareNum(actual: number, op: CmpOp, expected: number): boolean {
	switch (op) {
		case ">=": return actual >= expected;
		case "<=": return actual <= expected;
		case ">": return actual > expected;
		case "<": return actual < expected;
		case "==": return Math.abs(actual - expected) < 1e-9;
		case "!=": return Math.abs(actual - expected) >= 1e-9;
	}
}

function flowMatches(flow: NetCaptureFlow, needle: string): boolean {
	const q = needle.toLowerCase();
	const fields = [
		flow.src,
		flow.dst,
		flow.proto,
		flow.sport !== undefined ? String(flow.sport) : "",
		flow.dport !== undefined ? String(flow.dport) : "",
		flow.inner?.src ?? "",
		flow.inner?.dst ?? "",
		flow.inner?.proto ?? "",
		flow.inner?.sport !== undefined ? String(flow.inner.sport) : "",
		flow.inner?.dport !== undefined ? String(flow.inner.dport) : "",
	];
	return fields.some((f) => f.toLowerCase().includes(q));
}

function normalizeThroughput(value: number, unit: string | undefined): number {
	const u = (unit ?? "gbit/s").toLowerCase();
	if (u.startsWith("m")) return value / 1000;
	if (u.startsWith("k")) return value / 1_000_000;
	return value;
}

function evalRule(rule: string, target: NetResult): NetExpectRuleResult {
	const simple = /^([a-zA-Z0-9_]+)\s*(>=|<=|==|!=|>|<)\s*(-?[0-9.]+)\s*(.*)$/.exec(rule);
	if (simple) {
		const metric = simple[1]!.toLowerCase();
		const op = simple[2]! as CmpOp;
		const expectedNum = Number(simple[3]!);
		const unit = simple[4]?.trim();

		if (metric === "throughput" && target.kind === "iperf") {
			const expectedGbps = normalizeThroughput(expectedNum, unit);
			const passed = compareNum(target.totalGbps, op, expectedGbps);
			return {
				rule,
				passed,
				expected: `${op} ${expectedGbps} Gbit/s`,
				observed: `${target.totalGbps.toFixed(2)} Gbit/s`,
			};
		}
		if (metric === "loss" && (target.kind === "iperf" || target.kind === "latency")) {
			const actual = target.kind === "iperf" ? target.lostPercent : target.lossPercent;
			if (actual === undefined) {
				return { rule, passed: false, expected: `${op} ${expectedNum}%`, observed: "loss not present" };
			}
			return {
				rule,
				passed: compareNum(actual, op, expectedNum),
				expected: `${op} ${expectedNum}%`,
				observed: `${actual}%`,
			};
		}
		if (metric === "retransmits" && target.kind === "iperf") {
			if (target.retransmits === undefined) {
				return { rule, passed: false, expected: `${op} ${expectedNum}`, observed: "retransmits not present" };
			}
			return {
				rule,
				passed: compareNum(target.retransmits, op, expectedNum),
				expected: `${op} ${expectedNum}`,
				observed: String(target.retransmits),
			};
		}
		if (metric === "jitter" && target.kind === "iperf") {
			if (target.jitterMs === undefined) {
				return { rule, passed: false, expected: `${op} ${expectedNum} ms`, observed: "jitter not present" };
			}
			return {
				rule,
				passed: compareNum(target.jitterMs, op, expectedNum),
				expected: `${op} ${expectedNum} ms`,
				observed: `${target.jitterMs} ms`,
			};
		}
		if ((metric === "latency_min" || metric === "latency_avg" || metric === "latency_p99" || metric === "latency_max") && target.kind === "latency") {
			const map = {
				latency_min: target.minMs,
				latency_avg: target.avgMs,
				latency_p99: target.p99Ms,
				latency_max: target.maxMs,
			};
			const actual = map[metric];
			if (actual === undefined) {
				return { rule, passed: false, expected: `${op} ${expectedNum} ms`, observed: `${metric} not present` };
			}
			return {
				rule,
				passed: compareNum(actual, op, expectedNum),
				expected: `${op} ${expectedNum} ms`,
				observed: `${actual} ms`,
			};
		}
		if ((metric === "packets" || metric === "bytes" || metric === "reordering" || metric === "malformed") && target.kind === "capture") {
			const actual = target[metric];
			return {
				rule,
				passed: compareNum(actual, op, expectedNum),
				expected: `${op} ${expectedNum}`,
				observed: String(actual),
			};
		}
		return { rule, passed: false, expected: rule, observed: `Metric "${metric}" does not apply to ${target.kind} result` };
	}

	const flowRule = /^flow\s+(\S+)\s+(count|vlan)\s*(>=|<=|==|!=|>|<)\s*(-?[0-9.]+)\s*$/i.exec(rule);
	if (flowRule) {
		if (target.kind !== "capture") {
			return { rule, passed: false, expected: rule, observed: `Not a capture result (${target.kind})` };
		}
		const match = flowRule[1]!;
		const field = flowRule[2]!.toLowerCase();
		const op = flowRule[3]! as CmpOp;
		const expectedNum = Number(flowRule[4]!);
		const matched = target.flows.filter((f) => flowMatches(f, match));

		if (field === "count") {
			const totalPkts = matched.reduce((sum, f) => sum + f.packets, 0);
			return {
				rule,
				passed: compareNum(totalPkts, op, expectedNum),
				expected: `${op} ${expectedNum}`,
				observed: String(totalPkts),
			};
		}
		if (field === "vlan") {
			if (matched.length === 0) {
				return { rule, passed: false, expected: `vlan ${op} ${expectedNum}`, observed: `no flow matching "${match}"` };
			}
			const bad = matched.find((f) => f.vlan === undefined || !compareNum(f.vlan, op, expectedNum));
			const observed = matched.map((f) => (f.vlan !== undefined ? String(f.vlan) : "none")).join(",");
			return {
				rule,
				passed: !bad,
				expected: `vlan ${op} ${expectedNum}`,
				observed,
			};
		}
	}

	const counterRule = /^counter\s+(\S+)\s+(delta|rate)\s*(>=|<=|==|!=|>|<)\s*(-?[0-9.]+)\s*$/i.exec(rule);
	if (counterRule) {
		if (target.kind !== "counters") {
			return { rule, passed: false, expected: rule, observed: `Not a counters result (${target.kind})` };
		}
		const name = counterRule[1]!;
		const field = counterRule[2]!.toLowerCase();
		const op = counterRule[3]! as CmpOp;
		const expectedNum = Number(counterRule[4]!);
		const hits = target.changes.filter((c) => c.name === name || c.name.includes(name));
		const actual = hits.reduce((sum, c) => sum + (field === "delta" ? c.delta : c.ratePerSec), 0);
		return {
			rule,
			passed: compareNum(actual, op, expectedNum),
			expected: `${op} ${expectedNum}`,
			observed: String(actual),
		};
	}

	return { rule, passed: false, expected: rule, observed: "Unrecognized rule syntax" };
}

export const netExpect: ToolSpec = {
	name: "net_expect",
	summary: "Check measured network results against expectation rules (throughput, loss, retransmits, flows, counters).",
	args: [
		{ name: "result", type: "string", required: true, help: 'result id (e.g. "iperf-1", "last") or JSON string' },
		{ name: "rules", type: "string", required: false, help: "newline or semicolon-separated rules" },
	],
	body: { help: "optional multi-line rules (one per line)" },
	async run(args, ctx) {
		const netCtx = ctx as NetToolContext;
		const ref = String(args.result ?? "").trim();
		const target = lookupNetResult(ref, netCtx);
		if (!target) {
			return { ok: false, text: `Could not find network result "${ref || "last"}".` };
		}
		const rawRules = String(args.content ?? args.rules ?? "").trim();
		const ruleList = rawRules
			.split(/[\r\n;]+/)
			.map((r) => r.trim())
			.filter(Boolean);
		if (ruleList.length === 0) {
			return { ok: false, text: "Give at least one rule to check." };
		}

		const results = ruleList.map((r) => evalRule(r, target));
		const failed = results.filter((r) => !r.passed);
		const passed = failed.length === 0;
		const id = nextNetId(netCtx, "expect");
		const netResult: NetExpectResult = {
			kind: "expect",
			id,
			targetId: target.id,
			passed,
			rules: results,
		};
		storeNetResult(netCtx, netResult);

		if (passed) {
			return {
				ok: true,
				text: `[${id}] PASS (${results.length}/${results.length} rules matched on ${target.id}).`,
				netResult,
			};
		}
		const lines = [
			`[${id}] FAIL (${failed.length}/${results.length} rules failed on ${target.id}):`,
			...failed.map((f) => `  - ${f.rule} (expected ${f.expected}, observed ${f.observed})`),
		];
		return { ok: false, text: capLines(lines), netResult };
	},
};
