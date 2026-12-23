/**
 * P5 (t03 cd49f011-s2): a generated bench passed its own run with one check, made after enable, so it never checked q
 * with en low or reset high; it caught one of three independently faulty designs. After a passing run of a generated
 * bench, this names the drive cases no check runs in: a 1-bit input (not a clock) that no check sees at 0, or at a
 * non-zero value, and a vector input that checks see at only one value. Derived from the bench's own text: the
 * inputs connected to the design, the values set before the section and the assignments before each check. Reported
 * apart from the pass; it judges coverage, never correctness, and says nothing for sections with loops or conditions.
 */
import { sectionChecks } from "./tb_mismatch.ts";

const CLOCK = /^(?:clk|clock|aclk|.*_clk|clk_.*)$/i;

/** A Verilog literal's value, or undefined when it is not a literal (an expression, x or z). */
function literal(text: string): bigint | undefined {
	const t = text.trim().replace(/_/g, "");
	if (/^\d+$/.test(t)) return BigInt(t);
	const m = /^\d*'[sS]?([bBoOdDhH])([0-9a-fA-F]+)$/.exec(t);
	if (!m) return undefined;
	const base = { b: "0b", o: "0o", d: "", h: "0x" }[m[1]!.toLowerCase() as "b" | "o" | "d" | "h"];
	try { return BigInt(`${base}${m[2]}`); } catch { return undefined; }
}

export function benchCoverage(sources: readonly { rel: string; text: string }[], ja = false): string | undefined {
	const bench = sources.find((source) => source.text.includes("CHECKS BEGIN"));
	if (!bench) return undefined;
	const parsed = sectionChecks(bench.text);
	if (!parsed || parsed.loops || parsed.checks.length === 0) return undefined;
	const text = bench.text.replace(/\r\n?/g, "\n");
	const begin = text.indexOf("CHECKS BEGIN");
	// Inputs: regs the bench connects to the design by name.
	const connected = new Set([...text.matchAll(/\.\w+\s*\(\s*([A-Za-z_]\w*)\s*\)/g)].map((m) => m[1]!));
	const regs = new Map<string, boolean>();
	for (const m of text.matchAll(/^\s*reg\s*(\[[^\]]+\])?\s*([A-Za-z_][\w\s,]*);/gm)) for (const name of m[2]!.split(",").map((n) => n.trim())) if (connected.has(name) && !CLOCK.test(name)) regs.set(name, !!m[1]);
	if (!regs.size) return undefined;
	// Values set before the section in its initial block (the scaffold's reset sequence), in order.
	const head = text.slice(0, begin);
	const start = head.lastIndexOf("initial begin");
	const state = new Map<string, string>();
	for (const m of head.slice(start === -1 ? 0 : start).matchAll(/(?:^|[;\s])([A-Za-z_]\w*)\s*=\s*([^;=]+);/g)) if (regs.has(m[1]!)) state.set(m[1]!, m[2]!.trim());
	const seen = new Map<string, Set<string>>([...regs.keys()].map((name) => [name, new Set<string>()]));
	for (const check of parsed.checks) {
		const at = new Map(state);
		for (const pair of check.inputs) { const [name, value] = pair.split(" = "); if (regs.has(name!)) at.set(name!, value!); }
		for (const [name, value] of at) { const v = literal(value); if (v !== undefined) seen.get(name)!.add(regs.get(name) ? v.toString() : v === 0n ? "0" : "1"); }
	}
	const missing: string[] = [];
	for (const [name, vector] of regs) {
		const values = seen.get(name)!;
		if (vector) { if (values.size < 2) missing.push(ja ? `${name} はチェック時に ${values.size ? "1 つの値" : "既知の値"}しか取っていません` : `${name} is checked at ${values.size ? "one value only" : "no known value"}`); continue; }
		if (!values.has("0")) missing.push(ja ? `${name} = 0 のときのチェックがありません` : `no check runs with ${name} = 0`);
		if (!values.has("1")) missing.push(ja ? `${name} = 1 のときのチェックがありません` : `no check runs with ${name} = 1`);
	}
	if (!missing.length) return undefined;
	return ja
		? `カバレッジ (合格とは別): ${missing.join("、")}。この実行で確認できたのはチェックした場合だけです。これらの場合を、依頼で期待される値とともに tb_checks で追加してください。`
		: `Coverage (separate from the pass): ${missing.join("; ")}. The run shows only the cases it checks; add checks for these cases, with the values the request expects, using tb_checks.`;
}
