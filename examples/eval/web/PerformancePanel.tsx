import { useEffect, useState } from "react";
import type { EvalJob, EvalJobRequest } from "../src/dashboard-types.ts";

export function PerformancePanel({ server, disabled, start }: { server: string; disabled: boolean; start: (request: EvalJobRequest) => Promise<void> }) {
	const [servers, setServers] = useState<{ id: string; model: string }[]>([]);
	const [selected, setSelected] = useState<string[]>(server ? [server] : []);
	const [seconds, setSeconds] = useState(60);
	const [error, setError] = useState("");
	useEffect(() => { let active = true; void fetch("/api/config").then(async response => { if (!response.ok) throw Error("Could not load model servers."); return response.json() as Promise<{ servers: { id: string; model: string }[] }>; }).then(config => { if (active) setServers(config.servers); }, reason => { if (active) setError(String(reason)); }); return () => { active = false; }; }, []);
	useEffect(() => { if (server) setSelected(old => old.length ? old : [server]); }, [server]);
	return <section className="card evals-config">
		<h2>Evaluate model and hardware performance</h2>
		<p>Choose the model servers to compare, then run the default workflow. Each server is warmed up before latency, decode speed, prefill and concurrency measurements.</p>
		<p className="small muted">This measures the endpoint and its serving hardware together. Use Model quality for independently checked RTL correctness. No dataset or simulator is needed for performance measurements.</p>
		<fieldset className="evals-server-list"><legend>Models to compare</legend>{servers.map(item => <label className="check" key={item.id}><input type="checkbox" checked={selected.includes(item.id)} disabled={disabled} onChange={event => setSelected(old => event.target.checked ? [...old, item.id] : old.filter(id => id !== item.id))} /><span>{item.id} · {item.model}</span></label>)}</fieldset>
		<label>Request timeout, seconds<input className="input" type="number" min={1} max={3600} value={seconds} disabled={disabled} onChange={event => setSeconds(Math.max(1, Math.min(3600, Number(event.target.value) || 1)))} /></label>
		<p className="small muted">Default workflow: warm up → first-token latency → decode throughput → 1k-token prefill → concurrency 1 and 2. One repeat per measurement. Reports include CSV, JSON and HTML.</p>
		{error && <p role="alert" className="tone-bad">{error}</p>}
		<button className="btn btn-primary" type="button" disabled={disabled || !selected.length || selected.length > 8} onClick={() => void start({ suite: "performance", server: selected[0]!, servers: selected, mode: "raw", seconds }).catch(reason => setError(reason instanceof Error ? reason.message : String(reason)))}>Run default evaluation</button>
	</section>;
}

export function PerformanceResults({ job }: { job: EvalJob }) {
	if (!job.performance?.length) return null;
	return <div className="evals-results-table"><table><caption>Model and hardware comparison</caption><thead><tr><th>Server / model</th><th>First token</th><th>Decode</th></tr></thead><tbody>{job.performance.map(row => <tr key={row.server}><td>{row.server}<br /><span className="small muted">{row.model}</span></td><td>{row.ttftMs === null ? "Failed" : `${row.ttftMs.toFixed(1)} ms`}</td><td>{row.decodeTokensPerSec === null ? "Failed" : `${row.decodeTokensPerSec.toFixed(1)} tokens/s`}</td></tr>)}</tbody></table><p className="small muted">Prefill, concurrency, sample counts and errors are saved in report.html, report.md, results.csv and results.json in the artifact folder below.</p></div>;
}
