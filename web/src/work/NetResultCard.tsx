import { t } from "../i18n.ts";
import { useEffect, useState } from "react";
import type { NetCaptureFlow, NetResult } from "../../../src/shared/net.ts";
import {
	buildSavedRunJson,
	defaultSavedRunName,
	extractThroughputSeries,
	formatBytes,
	formatRateMbpsOrGbps,
	isDropOrErrorCounter,
	sanitizeRunName,
	summarizeNetResult,
	visibleFlows,
	type ThroughputSeries,
} from "./net-results.ts";

const SERIES_COLORS = ["var(--acc)", "var(--ok)", "var(--warn)", "var(--bad)", "var(--tintink)"];

export function ThroughputChart({ series, colors = SERIES_COLORS }: { series: ThroughputSeries[]; colors?: string[] }) {
	const [hover, setHover] = useState<{ label: string; sec: number; gbps: number } | null>(null);
	if (series.length === 0 || series.every(s => s.points.length === 0)) return null;

	const W = 520;
	const H = 170;
	const padL = 48;
	const padR = 14;
	const padT = 14;
	const padB = 28;
	const plotW = W - padL - padR;
	const plotH = H - padT - padB;

	const allPoints = series.flatMap(s => s.points);
	const maxSec = Math.max(0.1, ...allPoints.map(p => p.sec));
	const minSec = Math.min(0, ...allPoints.map(p => p.sec));
	const spanSec = Math.max(0.1, maxSec - minSec);
	const maxGbps = Math.max(0.01, ...allPoints.map(p => p.gbps)) * 1.1;

	const xOf = (sec: number) => padL + ((sec - minSec) / spanSec) * plotW;
	const yOf = (gbps: number) => padT + plotH - (gbps / maxGbps) * plotH;

	const yTicks = [0, maxGbps / 2, maxGbps];
	const xTicks = [minSec, minSec + spanSec / 2, maxSec];

	return <div className="net-chart-wrap">
		<svg className="net-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Throughput over time (Gbit/s vs seconds)">
			{yTicks.map((val, idx) => {
				const y = yOf(val);
				return <g key={idx}>
					<line x1={padL} y1={y} x2={W - padR} y2={y} stroke="var(--line)" strokeWidth="1" />
					<text x={padL - 6} y={y + 3} textAnchor="end" fontSize="10" fill="var(--muted)">
						{val >= 10 ? val.toFixed(1) : val.toFixed(2)}
					</text>
				</g>;
			})}
			{xTicks.map((val, idx) => {
				const x = xOf(val);
				return <text key={idx} x={x} y={H - 8} textAnchor="middle" fontSize="10" fill="var(--muted)">
					{val.toFixed(1)}s
				</text>;
			})}
			<line x1={padL} y1={padT} x2={padL} y2={padT + plotH} stroke="var(--line2)" strokeWidth="1" />
			<line x1={padL} y1={padT + plotH} x2={W - padR} y2={padT + plotH} stroke="var(--line2)" strokeWidth="1" />
			<text x={8} y={padT + plotH / 2} fontSize="10" fill="var(--muted)" transform={`rotate(-90 8 ${padT + plotH / 2})`} textAnchor="middle">Gbit/s</text>
			{series.map((s, si) => {
				const color = colors[si % colors.length]!;
				const pts = s.points.map(p => `${xOf(p.sec).toFixed(1)},${yOf(p.gbps).toFixed(1)}`).join(" ");
				return <g key={s.label}>
					{s.points.length > 1 && <polyline fill="none" stroke={color} strokeWidth="2" points={pts} />}
					{s.points.map((p, pi) => (
						<circle
							key={pi}
							cx={xOf(p.sec)}
							cy={yOf(p.gbps)}
							r="3.5"
							fill={color}
							onMouseEnter={() => setHover({ label: s.label, sec: p.sec, gbps: p.gbps })}
							onMouseLeave={() => setHover(null)}
						>
							<title>{`${s.label}: ${p.gbps.toFixed(2)} Gbit/s at ${p.sec.toFixed(2)}s`}</title>
						</circle>
					))}
				</g>;
			})}
		</svg>
		<div className="net-chart-foot small muted">
			<span className="net-legend">
				{series.map((s, si) => (
					<span key={s.label} className="net-legend-item">
						<span className="net-swatch" style={{ background: colors[si % colors.length] }} />
						{s.label}
					</span>
				))}
			</span>
			{hover && <span className="mono">{hover.label}: {hover.gbps.toFixed(2)} Gbit/s @ {hover.sec.toFixed(2)}s</span>}
		</div>
	</div>;
}

function formatTuple(f: NetCaptureFlow): string {
	const src = f.sport !== undefined ? `${f.src}:${f.sport}` : f.src;
	const dst = f.dport !== undefined ? `${f.dst}:${f.dport}` : f.dst;
	return `${src} -> ${dst} ${f.proto}`;
}

function formatInner(f: NetCaptureFlow): string {
	const parts: string[] = [];
	if (f.tunnel) parts.push(`${f.tunnel.kind} ${f.tunnel.vni}`);
	if (f.inner) {
		const src = f.inner.sport !== undefined ? `${f.inner.src}:${f.inner.sport}` : f.inner.src;
		const dst = f.inner.dport !== undefined ? `${f.inner.dst}:${f.inner.dport}` : f.inner.dst;
		parts.push(`${src} -> ${dst} ${f.inner.proto}`);
	}
	return parts.join(" · ") || "—";
}

export interface NetResultCardProps {
	result: NetResult;
	folder?: string;
	task?: string;
	wiresharkButton?: boolean;
	defaultExpanded?: boolean;
	hideSave?: boolean;
	onOpenFile?: (path: string) => void;
}

export function NetResultCard({
	result,
	folder,
	task,
	wiresharkButton = true,
	defaultExpanded = false,
	hideSave = false,
	onOpenFile,
}: NetResultCardProps) {
	const [open, setOpen] = useState(defaultExpanded);
	const [saving, setSaving] = useState(false);
	const [saveName, setSaveName] = useState(() => defaultSavedRunName(result));
	const [saveBusy, setSaveBusy] = useState(false);
	const [savedPath, setSavedPath] = useState("");
	const [saveError, setSaveError] = useState("");
	const [wiresharkReady, setWiresharkReady] = useState(false);
	const [wiresharkError, setWiresharkError] = useState("");

	const capturePcap = result.kind === "capture" ? result.pcapPath : "";

	useEffect(() => {
		if (!open || !wiresharkButton || !folder || !capturePcap) {
			setWiresharkReady(false);
			return;
		}
		const abort = new AbortController();
		const qs = new URLSearchParams({ folder, path: capturePcap });
		fetch(`/api/wireshark?${qs.toString()}`, { signal: abort.signal })
			.then(r => r.json())
			.then((data: { available?: boolean; exists?: boolean }) => {
				setWiresharkReady(Boolean(data.available && data.exists));
			})
			.catch(() => setWiresharkReady(false));
		return () => abort.abort();
	}, [open, wiresharkButton, folder, capturePcap]);

	async function handleSave() {
		if (!folder) return;
		const clean = sanitizeRunName(saveName);
		const relPath = `net-results/${clean}.json`;
		setSaveBusy(true);
		setSaveError("");
		try {
			const text = buildSavedRunJson(result, { name: clean, task });
			const res = await fetch("/api/file", {
				method: "PUT",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ folder, path: relPath, text }),
			});
			const data = (await res.json()) as { error?: string };
			if (!res.ok) throw new Error(data.error ?? "Failed to save run.");
			setSavedPath(relPath);
			setSaving(false);
		} catch (err) {
			setSaveError(err instanceof Error ? err.message : String(err));
		} finally {
			setSaveBusy(false);
		}
	}

	async function handleWireshark() {
		if (!folder || !capturePcap) return;
		setWiresharkError("");
		try {
			const res = await fetch("/api/wireshark", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ folder, path: capturePcap }),
			});
			const data = (await res.json()) as { error?: string };
			if (!res.ok) throw new Error(data.error ?? "Failed to open Wireshark.");
		} catch (err) {
			setWiresharkError(err instanceof Error ? err.message : String(err));
		}
	}

	const summary = summarizeNetResult(result);
	const series = open ? extractThroughputSeries(result) : [];

	return <div className="net-card card" data-contextual-target="network-result">
		<button
			type="button"
			className="btn btn-ghost net-card-summary"
			aria-expanded={open}
			onClick={() => setOpen(v => !v)}
		>
			<span className="pill">{result.kind}</span>
			<span className="mono small net-summary-text">{summary}</span>
			<span className="muted" aria-hidden="true">{open ? "▴" : "▾"}</span>
		</button>
		{open && <div className="net-card-body">
			{result.kind === "iperf" && <>
				<div className="net-kpis">
					<div className="net-kpi"><span className="label">Throughput</span><strong className="mono">{result.totalGbps.toFixed(2)} Gbit/s</strong></div>
					{result.protocol === "tcp"
						? <div className="net-kpi"><span className="label">Retransmits</span><strong className={`mono ${(result.retransmits ?? 0) > 0 ? "tone-warn" : ""}`}>{result.retransmits ?? 0}</strong></div>
						: <>
							<div className="net-kpi"><span className="label">Jitter</span><strong className="mono">{(result.jitterMs ?? 0).toFixed(3)} ms</strong></div>
							<div className="net-kpi"><span className="label">Loss</span><strong className={`mono ${(result.lostPercent ?? 0) > 0 ? "tone-bad" : ""}`}>{(result.lostPercent ?? 0).toFixed(2)}%</strong></div>
						</>}
					<div className="net-kpi"><span className="label">{t("Path")}</span><span className="mono small">{result.client} → {result.server} ({result.durationSec}s)</span></div>
					{(result.cpuHostPercent !== undefined || result.cpuRemotePercent !== undefined) && (
						<div className="net-kpi"><span className="label">CPU</span><span className="mono small">host {result.cpuHostPercent ?? "—"}% / remote {result.cpuRemotePercent ?? "—"}%</span></div>
					)}
				</div>
				<ThroughputChart series={series} />
			</>}

			{result.kind === "latency" && <div className="net-kpis">
				<div className="net-kpi"><span className="label">Min RTT</span><strong className="mono">{result.minMs.toFixed(2)} ms</strong></div>
				<div className="net-kpi"><span className="label">Avg RTT</span><strong className="mono">{result.avgMs.toFixed(2)} ms</strong></div>
				{result.p99Ms !== undefined && <div className="net-kpi"><span className="label">p99 RTT</span><strong className="mono">{result.p99Ms.toFixed(2)} ms</strong></div>}
				<div className="net-kpi"><span className="label">Loss</span><strong className={`mono ${result.lossPercent > 0 ? "tone-bad" : ""}`}>{result.lossPercent.toFixed(1)}%</strong></div>
				<div className="net-kpi"><span className="label">{t("Path")}</span><span className="mono small">{result.from} → {result.to} ({result.tool})</span></div>
			</div>}

			{result.kind === "expect" && <div className="net-expect">
				<div className="net-kpis">
					<div className="net-kpi"><span className="label">{t("Verdict")}</span><strong className={result.passed ? "tone-ok" : "tone-bad"}>{result.passed ? t("PASS") : t("FAIL")}</strong></div>
					<div className="net-kpi"><span className="label">Target</span><span className="mono small">{result.targetId}</span></div>
				</div>
				<table className="net-table small">
					<thead><tr><th>{t("Rule")}</th><th>{t("Expected")}</th><th>{t("Observed")}</th><th>{t("Status")}</th></tr></thead>
					<tbody>
						{result.rules.map((r, i) => <tr key={i}>
							<td className="mono">{r.rule}</td>
							<td className="mono">{r.expected}</td>
							<td className="mono">{r.observed}</td>
							<td className={r.passed ? "tone-ok" : "tone-bad"}>{r.passed ? t("PASS") : t("FAIL")}</td>
						</tr>)}
					</tbody>
				</table>
			</div>}

			{result.kind === "counters" && <>
				<div className="net-kpis">
					<div className="net-kpi"><span className="label">{t("Changed")}</span><strong className="mono">{result.changes.length}</strong></div>
					<div className="net-kpi"><span className="label">Hosts</span><span className="mono small">{result.hosts.join(", ")}</span></div>
					<div className="net-kpi"><span className="label">Ifaces</span><span className="mono small">{result.ifaces.join(", ")}</span></div>
					{result.elapsedSec !== undefined && <div className="net-kpi"><span className="label">{t("Elapsed")}</span><span className="mono small">{result.elapsedSec.toFixed(1)}s</span></div>}
				</div>
				{result.changes.length > 0 ? <table className="net-table small">
					<thead><tr><th>Host</th><th>Iface</th><th>Counter</th><th>Delta</th><th>Rate/s</th></tr></thead>
					<tbody>
						{result.changes.map((c, i) => {
							const bad = isDropOrErrorCounter(c);
							return <tr key={i} className={bad ? "tone-bad" : ""}>
								<td className="mono">{c.host}</td>
								<td className="mono">{c.iface}</td>
								<td className="mono">{c.name}</td>
								<td className="mono">{c.delta}</td>
								<td className="mono">{c.ratePerSec.toFixed(1)}</td>
							</tr>;
						})}
					</tbody>
				</table> : <div className="small muted">No counters changed.</div>}
			</>}

			{result.kind === "capture" && <>
				<div className="net-kpis">
					<div className="net-kpi"><span className="label">Packets</span><strong className="mono">{result.packets}</strong></div>
					<div className="net-kpi"><span className="label">Bytes</span><strong className="mono">{formatBytes(result.bytes)}</strong></div>
					<div className="net-kpi"><span className="label">Rate</span><strong className="mono">{formatRateMbpsOrGbps(result.bytes, result.seconds)}</strong></div>
					<div className="net-kpi"><span className="label">Reordering</span><strong className={`mono ${result.reordering > 0 ? "tone-warn" : ""}`}>{result.reordering}</strong></div>
					<div className="net-kpi"><span className="label">Malformed</span><strong className={`mono ${result.malformed > 0 ? "tone-bad" : ""}`}>{result.malformed}</strong></div>
				</div>
				<ThroughputChart series={series} />
				{result.flows.length > 0 && (() => {
					const { rows, hiddenCount } = visibleFlows(result.flows, 20);
					return <>
						<table className="net-table small">
							<thead><tr><th>5-tuple</th><th>VLAN</th><th>Inner header</th><th>Packets</th><th>Rate</th></tr></thead>
							<tbody>
								{rows.map((f, i) => <tr key={i}>
									<td className="mono">{formatTuple(f)}</td>
									<td className="mono">{f.vlan !== undefined ? `VLAN ${f.vlan}` : "—"}</td>
									<td className="mono">{formatInner(f)}</td>
									<td className="mono">{f.packets}</td>
									<td className="mono">{formatRateMbpsOrGbps(f.bytes, result.seconds)}</td>
								</tr>)}
							</tbody>
						</table>
						{hiddenCount > 0 && <div className="small muted">{hiddenCount} more</div>}
					</>;
				})()}
			</>}

			<div className="net-card-actions">
				{folder && !hideSave && !saving && (
					<button type="button" className="btn small" data-contextual-target="network-save-run" onClick={() => { setSaveName(defaultSavedRunName(result)); setSaving(true); }}>{t("Save run")}</button>
				)}
				{saving && <form className="net-save-form" onSubmit={(e) => { e.preventDefault(); void handleSave(); }}>
					<input
						className="input mono small"
						aria-label={t("Saved run name")}
						value={saveName}
						onChange={(e) => setSaveName(e.target.value)}
						disabled={saveBusy}
					/>
					<button type="submit" className="btn btn-primary small" disabled={saveBusy || !saveName.trim()}>{saveBusy ? "Saving…" : t("Save")}</button>
					<button type="button" className="btn btn-ghost small" disabled={saveBusy} onClick={() => setSaving(false)}>{t("Cancel")}</button>
				</form>}
				{savedPath && (
					onOpenFile
						? <button type="button" className="btn btn-ghost small mono tone-ok" onClick={() => onOpenFile(savedPath)}>{t("Saved")} {savedPath}</button>
						: <span className="small mono tone-ok">{t("Saved")} {savedPath}</span>
				)}
				{wiresharkReady && <button type="button" className="btn small" data-contextual-target="network-wireshark" onClick={() => void handleWireshark()}>{t("Open in Wireshark")}</button>}
				{saveError && <span className="small tone-bad" role="alert">{saveError}</span>}
				{wiresharkError && <span className="small tone-bad" role="alert">{wiresharkError}</span>}
			</div>
		</div>}
	</div>;
}
