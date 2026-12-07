import { useEffect, useRef, useState } from "react";
import type { EvalEvent, ResultRow } from "../../src/eval-types.ts";
import { listen } from "../../../../web/src/api.ts";
import { evalApi, evalEventsUrl } from "../eval-api.ts";
import { evalRunsApi, type SavedEvalDetail, type SavedEvalSummary } from "./eval-runs-api.ts";
import { ComparisonResults } from "../ComparisonResults.tsx";
import { filterOptions, filterResults, formatSeconds, summarizeResults, unfinishedEvalProblems } from "./logic.ts";
import type { ResultFilters } from "./logic.ts";
import "./results.css";

export function ResultsScreen() {
	const [rows, setRows] = useState<ResultRow[]>([]);
	const [filters, setFilters] = useState<ResultFilters>({ suite: "", level: "", model: "" });
	const [revision, setRevision] = useState(0);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState("");
	const [evalRuns, setEvalRuns] = useState<SavedEvalSummary[]>([]);
	const [openedEval, setOpenedEval] = useState<SavedEvalDetail | undefined>();
	const [evalBusy, setEvalBusy] = useState(false);
	const closeEvalStream = useRef<(() => void) | undefined>(undefined);

	const loadEvalRuns = () => {
		void evalRunsApi.list().then((items) => setEvalRuns(items), () => {});
	};

	useEffect(() => {
		let active = true;
		setLoading(true);
		loadEvalRuns();
		evalApi.results().then((next) => {
			if (active) { setRows(next); setError(""); }
		}, (reason: unknown) => {
			if (active) setError(reason instanceof Error ? reason.message : "Could not load results.");
		}).finally(() => { if (active) setLoading(false); });
		return () => { active = false; closeEvalStream.current?.(); };
	}, [revision]);

	async function openEvalRun(id: string) {
		setEvalBusy(true);
		try {
			const detail = await evalRunsApi.get(id);
			setOpenedEval(detail);
		} catch (reason) {
			setError(reason instanceof Error ? reason.message : "Could not open eval run.");
		} finally {
			setEvalBusy(false);
		}
	}

	async function deleteEvalRun(id: string) {
		setEvalBusy(true);
		try {
			await evalRunsApi.remove(id);
			if (openedEval?.id === id) setOpenedEval(undefined);
			loadEvalRuns();
		} catch (reason) {
			setError(reason instanceof Error ? reason.message : "Could not delete eval run.");
		} finally {
			setEvalBusy(false);
		}
	}

	async function rerunUnfinished(detail: SavedEvalDetail) {
		const unfinished = unfinishedEvalProblems(detail.state.problems);
		if (!unfinished.length) return;
		setEvalBusy(true);
		setError("");
		try {
			closeEvalStream.current?.();
			const { id } = await evalRunsApi.start({
				workflowId: detail.workflowId,
				server: detail.server,
				model: detail.model,
				problems: unfinished,
				repeats: 1,
			});
			loadEvalRuns();
			closeEvalStream.current = listen<EvalEvent>(evalEventsUrl(id), (event) => {
				if (event.type === "eval") {
					setOpenedEval({
						id,
						workflowId: detail.workflowId,
						workflowName: detail.workflowName,
						server: detail.server,
						model: detail.model,
						repeats: 1,
						state: event.state,
						startedAt: new Date().toISOString(),
						live: event.state.status === "running",
					});
					if (event.state.status !== "running") loadEvalRuns();
				}
			});
		} catch (reason) {
			setError(reason instanceof Error ? reason.message : "Could not start eval run.");
		} finally {
			setEvalBusy(false);
		}
	}
	const filtered = filterResults(rows, filters);
	const summaries = summarizeResults(filtered);
	const unfinished = openedEval && !openedEval.state.comparison ? unfinishedEvalProblems(openedEval.state.problems) : [];
	return (
		<section className="results-screen">
			<header className="results-header">
				<h1>Results</h1>
				<button type="button" className="btn" disabled={loading} onClick={() => setRevision((value) => value + 1)}>Reload</button>
				{(["suite", "level", "model"] as const).map((key) => (
					<label className="field" key={key}>
						{key === "suite" ? "Suite" : key === "level" ? "Level" : "Model"}
						<select className="input" value={filters[key]} onChange={(event) => setFilters({ ...filters, [key]: event.target.value })}>
							<option value="">All</option>
							{filterOptions(rows, key).map((value) => <option key={value} value={value}>{value}</option>)}
						</select>
					</label>
				))}
			</header>
			{error && <p className="tone-bad" role="alert">{error}</p>}
			<section className="card results-runs">
				<h2>Past VerilogEval runs</h2>
				{evalRuns.length === 0 ? <p className="muted">No saved VerilogEval runs yet.</p> : (
					<div className="results-scroll">
						<div className="results-grid" role="table" aria-label="Past VerilogEval runs">
							<div className="results-row results-columns small muted" role="row">
								{["Started", "Workflow", "Server and model", "Status", "Done", "Passed", "Time", "Actions"].map((label) => <div key={label} role="columnheader">{label}</div>)}
							</div>
							{evalRuns.map((run) => (
								<div className="results-row" role="row" key={run.id}>
									<div role="cell">{new Date(run.startedAt).toLocaleString()}</div>
									<div role="cell">{run.workflowName}</div>
									<div className="mono" role="cell">{run.server}{run.model && <div className="small muted">{run.model}</div>}</div>
									<div className={run.status === "done" ? "tone-ok" : run.status === "failed" ? "tone-bad" : "muted"} role="cell">{run.status}</div>
									<div role="cell">{run.doneCount} / {run.totalCount}</div>
									<div role="cell">{run.judgePasses?.length ? run.judgePasses.map((judge) => `${judge.name} ${judge.passCount}`).join(" · ") : run.passCount}</div>
									<div role="cell">{formatSeconds(run.seconds)}</div>
									<div role="cell">
										<button type="button" className="btn btn-ghost" disabled={evalBusy} onClick={() => void openEvalRun(run.id)}>Open</button>
										{run.status !== "running" && <button type="button" className="btn btn-ghost" disabled={evalBusy} onClick={() => void deleteEvalRun(run.id)}>Delete</button>}
									</div>
								</div>
							))}
						</div>
					</div>
				)}
				{openedEval && (
					<div className="card" style={{ marginTop: "1rem" }}>
						<div className="results-header">
							<h3>{openedEval.workflowName}{openedEval.model ? ` · ${openedEval.model}` : ""} · {openedEval.state.status}</h3>
							{unfinished.length > 0 && openedEval.state.status !== "running" && (
								<button type="button" className="btn btn-primary" disabled={evalBusy} onClick={() => void rerunUnfinished(openedEval)}>
									Run the unfinished ones again ({unfinished.length})
								</button>
							)}
							<button type="button" className="btn btn-ghost" onClick={() => setOpenedEval(undefined)}>Close</button>
						</div>
						{unfinished.length > 0 && openedEval.state.status !== "running" && (
							<p className="small muted">Unfinished: {unfinished.join(", ")}</p>
						)}
						{openedEval.state.comparison ? <ComparisonResults key={openedEval.id} state={openedEval.state} /> : <div className="results-scroll">
							<div className="results-grid" role="table" aria-label="Saved VerilogEval problems">
								<div className="results-row results-columns small muted" role="row">
									<div role="columnheader">Problem</div>
									<div role="columnheader">Status</div>
									{openedEval.state.judges.map((j) => <div role="columnheader" key={j.id}>{j.name}</div>)}
									<div role="columnheader">Time</div>
								</div>
								{openedEval.state.problems.map((p) => (
									<div className="results-row" role="row" key={p.key}>
										<div className="mono small" role="cell">{p.key}</div>
										<div role="cell">{p.status}</div>
										{openedEval.state.judges.map((j) => {
											const v = p.verdicts[j.id];
											return <div key={j.id} className={v === "PASS" ? "tone-ok" : v ? "tone-bad" : "muted"} role="cell">{v ?? "—"}</div>;
										})}
										<div role="cell">{formatSeconds(p.seconds)}</div>
									</div>
								))}
							</div>
						</div>}
					</div>
				)}
			</section>
			{loading && <p className="muted" role="status">Loading results…</p>}
			{!loading && !error && rows.length === 0 ? <p className="muted">No scored runs yet. Runs of scripts/eval_local.sh and scripts/h_task.sh are listed here.</p> : <>
				<div className="results-summaries">
					{summaries.map((group) => (
						<article className="card results-summary" key={JSON.stringify([group.suite, group.level, group.model, group.setup])}>
							<div className="small muted">{group.suite} {group.level} · {group.setup}</div>
							<div className="small mono results-model">{group.model}</div>
							<div className="results-count">{group.passed} of {group.total} passed</div>
							<div className="results-rate" role="meter" aria-label="Pass rate" aria-valuemin={0} aria-valuemax={100} aria-valuenow={100 * group.passed / group.total}>
								<div style={{ width: `${100 * group.passed / group.total}%` }} />
							</div>
						</article>
					))}
				</div>
				<section className="card results-runs">
					<h2>All runs</h2>
					<div className="results-scroll">
						<div className="results-grid" role="table" aria-label="All runs">
							<div className="results-row results-columns small muted" role="row">
								{["When", "Suite", "Level", "Setup", "Model", "Verdict", "Tool calls", "Time"].map((label) => <div key={label} role="columnheader">{label}</div>)}
							</div>
							{filtered.map((row, index) => (
								<div className="results-row" role="row" key={`${row.when}-${index}`}>
									<div role="cell">{new Date(row.when).toLocaleString()}</div>
									<div role="cell">{row.suite}</div><div role="cell">{row.level}</div><div role="cell">{row.setup}</div>
									<div className="mono" role="cell">{row.model}</div>
									<div className={row.verdict === "PASS" ? "tone-ok" : "tone-bad"} role="cell">{row.verdict}</div>
									<div role="cell">{row.toolCalls ?? "—"}</div><div role="cell">{formatSeconds(row.seconds)}</div>
								</div>
							))}
						</div>
					</div>
					{!loading && rows.length > 0 && filtered.length === 0 && <p className="muted results-no-match">No runs match these filters.</p>}
				</section>
			</>}
		</section>
	);
}
