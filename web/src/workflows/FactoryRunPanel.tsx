import { useEffect, useState } from "react";
import type { FactoryObservation, FactoryRunState } from "../../../src/shared/factory.ts";

export function FactoryObservations({ runId, factory }: { runId: string; factory: FactoryRunState }) {
	const url = `/api/runs/${encodeURIComponent(runId)}/observations`;
	const [rows, setRows] = useState<FactoryObservation[]>([]);
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	useEffect(() => {
		const controller = new AbortController();
		void fetch(url, { signal: controller.signal }).then(response => {
			if (!response.ok) throw new Error("Could not load observations.");
			return response.json() as Promise<FactoryObservation[]>;
		}).then(setRows).catch(error => { if (!controller.signal.aborted) setError(String(error)); });
		return () => controller.abort();
	}, [url]);
	return <section className="card wf-panel-card">
		<strong>Post-run observations</strong>
		{rows.length > 0 && <ul>{rows.map(row => <li key={row.id}>{row.requirement} · {row.outcome} · {row.evidence}</li>)}</ul>}
		<form className="wf-row" onSubmit={async event => {
			event.preventDefault();
			const form = event.currentTarget;
			const fields = Object.fromEntries(new FormData(form));
			setBusy(true);
			setError("");
			try {
				const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ ...fields, revision: factory.revision }) });
				const data = await response.json();
				if (!response.ok) throw new Error(data.error ?? "Could not save observation.");
				setRows(previous => [...previous, data]);
				form.reset();
			} catch (error) { setError(String(error)); }
			finally { setBusy(false); }
		}}>
			<label>Requirement <select name="requirement" className="input">{factory.requirements.map(row => <option key={row.id}>{row.id}</option>)}</select></label>
			<label>Outcome <select name="outcome" className="input"><option>pass</option><option>fail</option><option>correction</option></select></label>
			<label>Evidence <input name="evidence" className="input" required maxLength={4000} /></label>
			<button className="btn btn-primary" disabled={busy}>Record observation</button>
		</form>
		{error && <p role="alert">{error}</p>}
	</section>;
}

export function FactoryRunPanel({ factory, verified }: { factory: FactoryRunState; verified: boolean }) {
	return <section className="card wf-panel-card" aria-label="Factory evidence">
		<strong>{verified ? "Verified FPGA candidate" : "FPGA factory"}</strong>
		<div className="small">Candidate folder <code>{factory.workspace}</code></div>
		{factory.promotedWorkspace && <div className="small">Published snapshot <code>{factory.promotedWorkspace}</code></div>}
		<div className="small">Revision <code>{factory.revision.slice(0, 12)}</code></div>
		<ul>{factory.requirements.map(requirement => <li key={requirement.id}>
			{requirement.text}
			<ul>{requirement.checks.map(id => {
				const check = factory.checks.filter(check => check.stepId === id && check.revision === factory.revision).at(-1);
				return <li key={id}>{id} · {check ? (check.passed ? "Passed" : "Failed") : "Pending"}</li>;
			})}</ul>
		</li>)}</ul>
		<details><summary>Attempts ({factory.attempts.length})</summary>
			<ul>{factory.attempts.map((attempt, index) => <li key={index}>
				{attempt.stepId} · {attempt.strategy} · {attempt.server ?? "pending"} · {attempt.model ?? "pending"} · {attempt.status}
			</li>)}</ul>
		</details>
	</section>;
}
