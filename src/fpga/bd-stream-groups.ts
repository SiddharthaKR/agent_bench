/**
 * SE3: AXI4-Stream groups for bd_info. Streams between the same two blocks form one group, on one line, with a `*` path
 * that matches exactly the streams of its group (checked against every interface name on that block), how many there
 * are, and the clock and reset that Vivado's own ASSOCIATED_BUSIF and ASSOCIATED_RESET give their ends. Nothing is
 * guessed: an end that no clock pin names, or a clock that names no reset, is said to be not clear.
 *
 * Raw input, written by bd_info's Tcl (tab-separated, one item per line):
 *   P <block or /> <every interface name on it, space-separated>
 *   S <net> <source end> <sink end> <monitor ends, comma-separated>
 *   E <end> <clock pin> <clock net> <clock source> <reset pin> <reset net> <reset source>   (empty when not named)
 */

interface End { clk: string; clkNet: string; clkDrv: string; rst: string; rstNet: string; rstDrv: string }
interface Stream { from: string; to: string; monitors: string[] }

const blockOf = (p: string): string => p.slice(0, p.lastIndexOf("/")) || "/";
const nameOf = (p: string): string => p.slice(p.lastIndexOf("/") + 1);
const natural = (a: string, b: string): number => a.localeCompare(b, "en", { numeric: true });

/** The shortest `prefix*suffix` covering the names, if it matches no other name on the block; else undefined. */
function starOf(names: string[], all: string[]): string | undefined {
	if (names.length === 1) return names[0];
	let pre = names[0]!, suf = names[0]!;
	for (const n of names) {
		while (!n.startsWith(pre)) pre = pre.slice(0, -1);
		while (!n.endsWith(suf)) suf = suf.slice(1);
	}
	const min = Math.min(...names.map((n) => n.length));
	if (pre.length + suf.length > min) suf = suf.slice(pre.length + suf.length - min);
	const star = `${pre}*${suf}`;
	const re = new RegExp(`^${pre.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}.*${suf.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
	const hits = all.filter((n) => re.test(n));
	return hits.length === names.length && names.every((n) => hits.includes(n)) ? star : undefined;
}

export function streamGroups(raw: string, ja: boolean): string {
	const pins = new Map<string, string[]>(), ends = new Map<string, End>(), streams: Stream[] = [];
	for (const line of raw.split(/\r?\n/)) {
		const [k, a = "", b = "", c = "", d = "", e = "", f = "", g = ""] = line.split("\t");
		if (k === "P") pins.set(a, b.split(" ").filter(Boolean));
		else if (k === "S") streams.push({ from: b, to: c, monitors: d.split(",").filter(Boolean) });
		else if (k === "E") ends.set(a, { clk: b, clkNet: c, clkDrv: d, rst: e, rstNet: f, rstDrv: g });
	}
	if (!streams.length) return "";
	const groups = new Map<string, Stream[]>();
	for (const s of streams) {
		const key = `${blockOf(s.from)}\t${blockOf(s.to)}`;
		groups.set(key, [...(groups.get(key) ?? []), s]);
	}
	const t = ja
		? { head: "== ストリームのグループ (同じ 2 つのブロック間のストリーム。* のパスはそのグループのストリームだけに一致します)", count: (n: number) => `${n} 本`, watched: (m: string) => ` (${m} も観測)`, clock: "クロック", reset: "リセット", net: "ネット", unclear: "不明", noClock: (p: string) => `${p} を指すクロックピンがありません`, noReset: (p: string) => `${p} のリセットが指定されていません`, open: (p: string) => `${p} が接続されていません`, src: " (送り側)", sink: " (受け側)", sep: "、" }
		: { head: "== Stream groups (streams between the same two blocks; a * path matches exactly the streams of its group)", count: (n: number) => `${n} stream${n === 1 ? "" : "s"}`, watched: (m: string) => ` (also watched by ${m})`, clock: "clock", reset: "reset", net: "net", unclear: " not clear", noClock: (p: string) => `no clock pin names ${p}`, noReset: (p: string) => `no reset is named for ${p}`, open: (p: string) => `${p} is not connected`, src: " at the source", sink: " at the sink", sep: ", " };
	// One side of a group: every end must name the same clock (or reset); otherwise say which end does not.
	const side = (list: string[], kind: "clk" | "rst"): { text?: string; why?: string } => {
		for (const p of list) {
			const e = ends.get(p);
			if (!e?.clk) return { why: t.noClock(p) };
			if (kind === "clk" && !e.clkNet) return { why: t.open(e.clk) };
			if (kind === "rst" && !e.rst) return { why: t.noReset(p) };
			if (kind === "rst" && !e.rstNet) return { why: t.open(e.rst) };
		}
		const got = new Set(list.map((p) => { const e = ends.get(p)!; return kind === "clk" ? `${e.clkDrv || e.clk} (${t.net} ${e.clkNet})` : `${e.rstDrv || e.rst} (${t.net} ${e.rstNet})`; }));
		return got.size === 1 ? { text: [...got][0] } : { why: [...got].join(t.sep) };
	};
	const word = (kind: "clk" | "rst") => (kind === "clk" ? t.clock : t.reset);
	const both = (from: string[], to: string[], kind: "clk" | "rst"): string => {
		const a = side(from, kind), b = side(to, kind);
		if (a.why || b.why) return `${word(kind)}${t.unclear} (${a.why ?? b.why})`;
		return a.text === b.text ? `${word(kind)} ${a.text}` : `${word(kind)} ${a.text}${t.src}${t.sep}${b.text}${t.sink}`;
	};
	const out = [t.head];
	for (const list of groups.values()) {
		list.sort((x, y) => natural(x.from, y.from));
		const from = list.map((s) => s.from), to = list.map((s) => s.to);
		const fb = blockOf(from[0]!), tb = blockOf(to[0]!);
		const fs = starOf(from.map(nameOf), pins.get(fb) ?? []), ts = starOf(to.map(nameOf), pins.get(tb) ?? []);
		// A sink star is read in the same order as the source star, so it is used only when the pairs line up that way.
		const inOrder = [...to].sort(natural).every((p, i) => p === to[i]);
		const path = (b: string, n: string) => `${b === "/" ? "" : b}/${n}`;
		const pairs = fs && ts && inOrder ? `${path(fb, fs)} -> ${path(tb, ts)}` : list.map((s) => `${s.from} -> ${s.to}`).join(t.sep);
		const monitors = [...new Set(list.flatMap((s) => s.monitors))];
		out.push(`- ${t.count(list.length)}: ${pairs}${monitors.length ? t.watched(monitors.join(t.sep)) : ""}; ${both(from, to, "clk")}; ${both(from, to, "rst")}`);
	}
	return out.join("\n");
}
