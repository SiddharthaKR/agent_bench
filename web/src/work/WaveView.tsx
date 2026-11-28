import { useEffect, useMemo, useState } from "react";
import { boxes, timeX, type Sample } from "./wave-layout.ts";
import "./wave.css";

interface Signal { id: string; name: string; width: number }
interface Page {
	signals: Signal[]; duration: number; timescale: string; truncated: boolean;
	changes: { id: string; time: number; value: string }[]; initial: Record<string, string>;
}
async function load(folder: string, path: string, signal: AbortSignal, params: Record<string, string> = {}): Promise<Page> {
	const response = await fetch("/api/wave?" + new URLSearchParams({ folder, path, ...params }), { signal });
	const data = await response.json();
	if (!response.ok) throw Error(data.error);
	return data;
}
function viewport(center: number, span: number, duration: number) {
	const width = Math.min(duration, Math.max(1, span));
	const from = Math.max(0, Math.min(duration - width, center - width / 2));
	return { from, to: from + width };
}
export function WaveView({ folder, path, focus }: { folder: string; path: string; focus?: number }) {
	const [meta, setMeta] = useState<Page>(), [page, setPage] = useState<Page>();
	const [selected, choose] = useState<string[]>([]), [search, setSearch] = useState("");
	const [range, setRange] = useState({ from: 0, to: 1 }), [cursor, setCursor] = useState<number>(), [error, setError] = useState("");
	useEffect(() => {
		const abort = new AbortController();
		load(folder, path, abort.signal).then(data => {
			setMeta(data); choose(data.signals.slice(0, 4).map(s => s.name));
		}).catch(e => { if (!abort.signal.aborted) setError(String(e)); });
		return () => abort.abort();
	}, [folder, path]);
	const duration = Math.max(1, meta?.duration ?? 1);
	useEffect(() => {
		const hash = /^#t=(\d+(?:\.\d+)?)$/.exec(location.hash);
		const center = focus ?? (hash ? Number(hash[1]) : undefined);
		setCursor(center);
		setRange(center === undefined ? { from: 0, to: duration } : viewport(center, Math.max(10, duration / 10), duration));
	}, [focus, duration]);
	useEffect(() => {
		if (!meta) return;
		const abort = new AbortController();
		setPage(undefined); setError("");
		load(folder, path, abort.signal, { signals: selected.join(","), from: String(range.from), to: String(range.to) })
			.then(setPage).catch(e => { if (!abort.signal.aborted) setError(String(e)); });
		return () => abort.abort();
	}, [folder, path, selected, range, meta]);
	const series = useMemo(() => {
		const map = new Map<string, Sample[]>();
		if (!page) return map;
		for (const signal of page.signals) map.set(signal.id, [{ time: range.from, value: page.initial[signal.id] ?? "x" }]);
		for (const change of page.changes) map.get(change.id)?.push(change);
		return map;
	}, [page, range.from]);
	const span = range.to - range.from, center = range.from + span / 2;
	const move = (c: number, w: number) => setRange(viewport(c, w, duration));
	const active = (meta?.signals ?? []).filter(s => selected.includes(s.name));
	const x = (t: number) => timeX(t, range.from, range.to, 800);
	const last = page?.truncated ? page.changes.at(-1)!.time : range.to;
	return <section className="wave-view" aria-label="Wave">
		<header className="work-edit-heading"><strong>Wave</strong><span className="work-path">{path}</span>
			{meta && <span className="pill">{meta.timescale} / tick</span>}</header>
		{error && <p role="alert" className="tone-bad">{error}</p>}
		<div className="wave-body"><aside><input className="input" aria-label="Search signals" placeholder="Search signals" value={search} onChange={e => setSearch(e.target.value)} />
			{meta?.signals.filter(s => s.name.toLowerCase().includes(search.toLowerCase())).map(s => <label key={s.name}>
				<input type="checkbox" checked={selected.includes(s.name)} onChange={e => choose(e.target.checked ? [...selected, s.name] : selected.filter(n => n !== s.name))} />{s.name}</label>)}</aside>
			<div className="wave-plot"><div className="work-actions">
				{[["Pan left", -1, 1], ["Zoom in", 0, 0.5], ["Zoom out", 0, 2], ["Pan right", 1, 1]].map(([label, p, z]) => <button type="button" key={label} className="btn small" onClick={() => move(center + Number(p) * span / 3, span * Number(z))}>{label}</button>)}
				{cursor !== undefined && <output>Cursor {cursor}</output>}</div>
				{page?.truncated && <p>Showing the first 20,000 changes. Zoom in for more detail.</p>}
				<svg role="img" aria-label="Signal waveforms" viewBox={"0 0 800 " + (38 + active.length * 50)} onWheel={e => {
					const rect = e.currentTarget.getBoundingClientRect();
					const anchor = range.from + span * (e.clientX - rect.left) / rect.width;
					if (e.shiftKey || e.deltaX) move(center + Math.sign(e.deltaX || e.deltaY) * span / 5, span);
					else { const factor = e.deltaY > 0 ? 1.4 : 1 / 1.4; move(anchor + (center - anchor) * factor, span * factor); }
				}} onClick={e => { const rect = e.currentTarget.getBoundingClientRect(); setCursor(Math.round(range.from + span * (e.clientX - rect.left) / rect.width)); }}>
					{Array.from({ length: 6 }, (_, i) => <g key={i}><line x1={160 * i} x2={160 * i} y1={20} y2={38 + active.length * 50} className="wave-grid" /><text x={160 * i} y={15} textAnchor={i === 5 ? "end" : "start"}>{Number((range.from + span * i / 5).toPrecision(6))}</text></g>)}
					{active.map((s, i) => {
						const y = 38 + i * 50, samples = series.get(s.id) ?? [];
						const sample = cursor === undefined || cursor > last ? undefined : samples.reduce<Sample | undefined>((found, v) => v.time <= cursor ? v : found, undefined);
						return <g key={s.name}><text x={2} y={y}>{s.name}{sample ? " = " + sample.value : ""}</text>
							{boxes(samples, range.from, last).map((v, j) => {
								const a = x(v.start), b = x(v.end), unknown = /[xz]/i.test(v.value.replace(/^0x/, ""));
								const top = y + 5, bottom = y + 23;
								return <g key={j} className={unknown ? "wave-unknown" : "wave-value"}>
									{s.width === 1 && !unknown ? <path d={"M" + a + " " + (v.value === "1" ? top : bottom) + " H" + b + (v.end < last ? " V" + (v.value === "1" ? bottom : top) : "")} />
										: <><rect x={a} y={top} width={b - a} height={18} />{b - a > 12 && <svg x={a} y={top} width={b - a} height={18}><text x={3} y={14}>{v.value}</text></svg>}</>}
								</g>;
							})}</g>;
					})}
					{cursor !== undefined && <line className="wave-cursor" x1={x(cursor)} x2={x(cursor)} y1={20} y2={38 + active.length * 50} />}
				</svg></div></div>
	</section>;
}

