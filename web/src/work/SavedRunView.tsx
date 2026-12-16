import { t } from "../i18n.ts";
import { useEffect, useMemo, useState } from "react";
import type { TreeNode } from "../../../src/shared/api.ts";
import { NetResultCard, ThroughputChart } from "./NetResultCard.tsx";
import {
	compareRuns,
	listNetResultFiles,
	parseSavedRun,
	type CompareBar,
	type RunComparison,
} from "./net-results.ts";

function TotalsBarChart({ bars, aLabel, bLabel }: { bars: CompareBar[]; aLabel: string; bLabel: string }) {
	if (bars.length === 0) return null;
	const W = 520;
	const rowH = 54;
	const H = bars.length * rowH + 16;
	const padL = 110;
	const padR = 70;
	const barW = W - padL - padR;

	return <div className="net-chart-wrap">
		<svg className="net-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Totals comparison">
			{bars.map((bar, idx) => {
				const maxVal = Math.max(0.01, bar.a, bar.b);
				const y0 = 10 + idx * rowH;
				const wA = (bar.a / maxVal) * barW;
				const wB = (bar.b / maxVal) * barW;
				const fmt = (n: number) => `${n >= 10 ? n.toFixed(1) : n.toFixed(2)}${bar.unit ? ` ${bar.unit}` : ""}`;
				return <g key={bar.label}>
					<text x={padL - 8} y={y0 + 24} textAnchor="end" fontSize="11" fill="var(--ink)">{bar.label}</text>
					<rect x={padL} y={y0 + 4} width={Math.max(2, wA)} height={14} rx="3" fill="var(--acc)" />
					<text x={padL + Math.max(2, wA) + 6} y={y0 + 15} fontSize="10" fill="var(--muted)">{aLabel}: {fmt(bar.a)}</text>
					<rect x={padL} y={y0 + 22} width={Math.max(2, wB)} height={14} rx="3" fill="var(--warn)" />
					<text x={padL + Math.max(2, wB) + 6} y={y0 + 33} fontSize="10" fill="var(--muted)">{bLabel}: {fmt(bar.b)}</text>
				</g>;
			})}
		</svg>
	</div>;
}

function ComparisonPanel({ cmp }: { cmp: RunComparison }) {
	const overlaid = [...cmp.seriesA, ...cmp.seriesB];
	const colors = [
		...cmp.seriesA.map(() => "var(--acc)"),
		...cmp.seriesB.map(() => "var(--warn)"),
	];
	return <section className="net-compare card">
		<div className="net-compare-head">
			<strong>{t("Compare:")} <span className="mono">{cmp.aLabel}</span> vs <span className="mono">{cmp.bLabel}</span></strong>
		</div>
		<TotalsBarChart bars={cmp.totals} aLabel={cmp.aLabel} bLabel={cmp.bLabel} />
		{overlaid.length > 0 && <ThroughputChart series={overlaid} colors={colors} />}
		{cmp.metrics.length > 0 && <table className="net-table small">
			<thead>
				<tr><th>Metric</th><th>{cmp.aLabel}</th><th>{cmp.bLabel}</th><th>{t("Diff")}</th><th>% change</th></tr>
			</thead>
			<tbody>
				{cmp.metrics.map(m => {
					const diffText = `${m.diff >= 0 ? "+" : ""}${m.diff.toFixed(2)}${m.unit ? ` ${m.unit}` : ""}`;
					const pctText = m.pctChange === null ? "—" : `${m.pctChange >= 0 ? "+" : ""}${m.pctChange.toFixed(1)}%`;
					return <tr key={m.label}>
						<td>{m.label}</td>
						<td className="mono">{m.a.toFixed(2)}{m.unit ? ` ${m.unit}` : ""}</td>
						<td className="mono">{m.b.toFixed(2)}{m.unit ? ` ${m.unit}` : ""}</td>
						<td className="mono">{diffText}</td>
						<td className="mono">{pctText}</td>
					</tr>;
				})}
			</tbody>
		</table>}
		{cmp.counters.length > 0 && <table className="net-table small">
			<thead>
				<tr><th>Host</th><th>Iface</th><th>Counter</th><th>{cmp.aLabel}</th><th>{cmp.bLabel}</th><th>{t("Diff")}</th></tr>
			</thead>
			<tbody>
				{cmp.counters.map((c, idx) => <tr key={idx} className={c.priority ? "tone-bad" : ""}>
					<td className="mono">{c.host}</td>
					<td className="mono">{c.iface}</td>
					<td className="mono">{c.name}</td>
					<td className="mono">{c.aDelta ?? "—"}</td>
					<td className="mono">{c.bDelta ?? "—"}</td>
					<td className="mono">{c.diff === null ? "—" : `${c.diff >= 0 ? "+" : ""}${c.diff}`}</td>
				</tr>)}
			</tbody>
		</table>}
	</section>;
}

export interface SavedRunViewProps {
	folder: string;
	path: string;
	text: string;
	wiresharkButton?: boolean;
	initialCompareText?: string;
}

export function SavedRunView({ folder, path, text, wiresharkButton = true, initialCompareText }: SavedRunViewProps) {
	const saved = useMemo(() => parseSavedRun(text), [text]);
	const [choices, setChoices] = useState<string[]>([]);
	const [comparePath, setComparePath] = useState("");
	const [compareText, setCompareText] = useState(initialCompareText ?? "");
	const [compareError, setCompareError] = useState("");

	useEffect(() => {
		if (!folder) return;
		const abort = new AbortController();
		fetch(`/api/tree?${new URLSearchParams({ folder }).toString()}`, { signal: abort.signal })
			.then(r => r.json())
			.then((tree: TreeNode[]) => {
				if (Array.isArray(tree)) setChoices(listNetResultFiles(tree, path));
			})
			.catch(() => setChoices([]));
		return () => abort.abort();
	}, [folder, path]);

	useEffect(() => {
		if (!comparePath || !folder) return;
		const abort = new AbortController();
		setCompareError("");
		fetch(`/api/file?${new URLSearchParams({ folder, path: comparePath }).toString()}`, { signal: abort.signal })
			.then(async r => {
				const data = (await r.json()) as { text?: string; error?: string };
				if (!r.ok) throw new Error(data.error ?? "Failed to load comparison run.");
				setCompareText(data.text ?? "");
			})
			.catch((err: unknown) => {
				if (err instanceof DOMException && err.name === "AbortError") return;
				setCompareError(err instanceof Error ? err.message : String(err));
			});
		return () => abort.abort();
	}, [folder, comparePath]);

	const comparedRun = useMemo(() => (compareText ? parseSavedRun(compareText) : null), [compareText]);
	const comparison = useMemo(() => (saved && comparedRun ? compareRuns(saved, comparedRun) : null), [saved, comparedRun]);

	if (!saved) {
		return <div className="work-padding tone-bad">This file is not a saved network result.</div>;
	}

	return <div className="net-saved-view" data-contextual-target="network-saved-view">
		<div className="work-edit-heading">
			<span className="work-path">{saved.name}</span>
			{saved.savedAt && <span className="small muted mono">{saved.savedAt}</span>}
			{saved.hosts && saved.hosts.length > 0 && <span className="pill">{saved.hosts.join(", ")}</span>}
			<label className="net-compare-picker small" data-contextual-target="network-compare">
				<span>{t("Compare with…")}</span>
				<select className="input small" value={comparePath} onChange={(e) => {
					setComparePath(e.target.value);
					if (!e.target.value) setCompareText("");
				}}>
					<option value="">{t("None")}</option>
					{choices.map(choice => <option key={choice} value={choice}>{choice}</option>)}
				</select>
			</label>
		</div>
		{saved.task && <div className="small muted net-saved-task">{saved.task}</div>}
		{compareError && <div className="small tone-bad" role="alert">{compareError}</div>}
		<NetResultCard result={saved.result} folder={folder} task={saved.task} wiresharkButton={wiresharkButton} defaultExpanded hideSave />
		{comparison && <ComparisonPanel cmp={comparison} />}
	</div>;
}
