import { useEffect, useState } from "react";
import type { EvalJob, EvalJobRequest } from "../src/dashboard-types.ts";

export function PerformancePanel({ server, model, disabled, start }: { server: string; model: string; disabled: boolean; start: (request: EvalJobRequest) => Promise<void> }) {
	const [servers, setServers] = useState<{ id: string; model: string }[]>([]);
	const [selected, setSelected] = useState(server);
	const [seconds, setSeconds] = useState(60);
	const [error, setError] = useState("");
	useEffect(() => { let active = true; void fetch("/api/config").then(async response => { if (!response.ok) throw Error("Could not load model servers."); return response.json() as Promise<{ servers: { id: string; model: string }[] }>; }).then(config => { if (active) setServers(config.servers); }, reason => { if (active) setError(String(reason)); }); return () => { active = false; }; }, []);
	useEffect(() => { if (server) setSelected(old => old || server); }, [server]);
	return <section className="card evals-config">
		<h2>Evaluate model and hardware performance</h2>
		<p>Choose one configured model and produce its own measured scorecard. Each run warms the model before measuring latency, decode speed, prefill and concurrency.</p>
		<p className="small muted">This records one model and the hardware serving it; it does not rank or compare models. Use Model quality for independently checked RTL correctness. No dataset or simulator is needed here.</p>
		<label>Model to evaluate<select className="input" value={selected} disabled={disabled} onChange={event => setSelected(event.target.value)}><option value="">Choose a configured model…</option>{servers.map(item => <option key={item.id} value={item.id}>{item.id} · {item.model}</option>)}</select></label>
		<label>Request timeout, seconds<input className="input" type="number" min={1} max={3600} value={seconds} disabled={disabled} onChange={event => setSeconds(Math.max(1, Math.min(3600, Number(event.target.value) || 1)))} /></label>
		<p className="small muted">Default workflow: warm up → first-token latency → decode throughput → 1k-token prefill → concurrency 1 and 2. One repeat per measurement. It writes a CSV, JSON, Markdown and HTML scorecard.</p>
		{error && <p role="alert" className="tone-bad">{error}</p>}
		<button className="btn btn-primary" type="button" disabled={disabled || !selected || (selected === server && !model)} onClick={() => void start({ suite: "performance", server: selected, ...(selected === server && model ? { model } : {}), servers: [selected], mode: "raw", seconds }).catch(reason => setError(reason instanceof Error ? reason.message : String(reason)))}>Run model scorecard</button>
	</section>;
}

export function PerformanceResults({ job }: { job: EvalJob }) {
	if (!job.performance?.length) return null;
	return <div className="evals-results-table"><table><caption>Model and hardware scorecard</caption><thead><tr><th>Server / model</th><th>Time to first token</th><th>Decode throughput</th></tr></thead><tbody>{job.performance.map(row => <tr key={row.server}><td>{row.server}<br /><span className="small muted">{row.model}</span></td><td>{row.ttftMs === null ? "Unavailable" : `${row.ttftMs.toFixed(1)} ms`}</td><td>{row.decodeTokensPerSec === null ? "Unavailable" : `${row.decodeTokensPerSec.toFixed(1)} tokens/s`}</td></tr>)}</tbody></table><p className="small muted">The artifact folder below contains the full scorecard: model metadata, warm-up, latency percentiles, decode and prefill throughput, concurrency, hardware details, samples and any errors.</p></div>;
}
