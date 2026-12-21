import { agentNameText, japanese, t, tMessage } from "../i18n.ts";
import { useEffect, useRef, useState } from "react";
import type { ScreenProps } from "../App.tsx";
import type { TraceDetail, TraceInfo, TraceRow } from "../../../src/shared/trace.ts";
import { api } from "../api.ts";
import { filterRows, filterRuns, formatElapsed, formatTokens, isTraceError, selectTrace, traceStatus, type TraceFilters } from "./logic.ts";
import { VerificationCard } from "../fpga/VerificationCard.tsx";
import "./trace.css";

function TimelineRow({ row }: { row: TraceRow }) {
	const [expanded, setExpanded] = useState(false);
	const [raw, setRaw] = useState(false);
	const [copied, setCopied] = useState(false);
	const [error, setError] = useState("");
	const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	useEffect(() => () => clearTimeout(timer.current), []);
	async function copy() {
		try {
			await navigator.clipboard.writeText(row.text);
			setCopied(true);
			setError("");
			clearTimeout(timer.current);
			timer.current = setTimeout(() => setCopied(false), 1500);
		} catch { setError("Could not copy text."); }
	}
	return (
		<div className={`trace-event card${isTraceError(row.kind) ? " trace-event-error" : ""}`}>
			<button type="button" className="trace-row" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
				<span className="trace-direction small muted">{t(row.kind === "question" ? "agent / user" : row.direction === "sent" ? "agent → model" : "model → agent")}</span>
				<span className="trace-tag" data-kind={row.kind}>{t(row.kind)}</span>
				<span className="trace-title">{row.title || t(row.kind)}</span>
				<span className="small muted">#{row.call}</span>
			</button>
			{expanded && <div className="trace-expanded">
				<div className="small muted">{row.meta}</div>
				<pre className="trace-text mono">{row.text}</pre>
				<div className="trace-actions">
					<button type="button" className="btn" onClick={() => void copy()}>{t(copied ? "Copied" : "Copy")}</button>
					<button type="button" className="btn" aria-pressed={raw} onClick={() => setRaw(!raw)}>{t("Raw JSON")}</button>
				</div>
				{error && <div className="small tone-bad" role="alert">{error}</div>}
				{raw && <pre className="trace-text mono">{JSON.stringify(row.raw, null, 1)}</pre>}
			</div>}
		</div>
	);
}

const noFilters: TraceFilters = { query: "", model: "", agent: "", status: "", session: "" };

export function TraceScreen({ sessionId, visible, requestedTraceId, onClearRequestedTrace }: ScreenProps & {
	sessionId: string; visible: boolean; requestedTraceId?: string; onClearRequestedTrace?: () => void;
}) {
	const [runs, setRuns] = useState<TraceInfo[]>([]);
	const [selection, setSelection] = useState({ id: "", sessionId: "" });
	const [filters, setFilters] = useState(noFilters);
	const [detail, setDetail] = useState<TraceDetail | null>(null);
	const [errorsOnly, setErrorsOnly] = useState(false);
	const [follow, setFollow] = useState(false);
	const [reload, setReload] = useState(0);
	const [revision, setRevision] = useState(0);
	const [listError, setListError] = useState("");
	const [detailError, setDetailError] = useState("");
	const [loaded, setLoaded] = useState(false);
	const filtered = filterRuns(runs, filters, sessionId);
	const currentChat = sessionId && runs.find((run) => run.sessionId === sessionId);
	const selected = requestedTraceId || selectTrace(filtered, selection.sessionId === sessionId ? selection.id : "", sessionId, follow);
	const currentChatHidden = currentChat && !filtered.some((run) => run.sessionId === sessionId);
	const activeFilters = Object.values(filters).some(Boolean);
	const optionsFor = (key: "model" | "agent") => [...new Set([...runs.map((run) => run[key]), filters[key]].filter(Boolean))].sort();

	function setFilter<K extends keyof TraceFilters>(key: K, value: TraceFilters[K]) {
		setFilters((previous) => ({ ...previous, [key]: value }));
	}

	useEffect(() => {
		if (!visible) return;
		let active = true;
		let pending = false;
		async function refresh() {
			if (pending) return;
			pending = true;
			try {
				const list = await api.traces();
				if (!active) return;
				setRuns(list);
				setLoaded(true);
				setListError("");
				setRevision((value) => value + 1);
			} catch (error) {
				if (active) setListError(error instanceof Error ? error.message : "Could not load traces.");
			} finally { pending = false; }
		}
		void refresh();
		const interval = setInterval(() => void refresh(), 5000);
		return () => { active = false; clearInterval(interval); };
	}, [visible, sessionId, reload]);

	useEffect(() => {
		if (!visible) return;
		let active = true;
		setDetailError("");
		if (!selected) { setDetail(null); return; }
		api.trace(selected).then((value) => {
			if (active) setDetail(value);
		}, (error: unknown) => {
			if (active) {
				setDetail(null);
				setDetailError(error instanceof Error ? error.message : "Could not load trace.");
			}
		});
		return () => { active = false; };
	}, [selected, revision, visible]);

	const current = detail?.info.id === selected ? detail : null;
	const info = current?.info ?? runs.find((run) => run.id === selected);
	const rows = filterRows(current?.rows ?? [], errorsOnly);
	return (
		<section className="trace-screen">
			<header className="trace-header">
				<h1>{t("Trace")}</h1>
				<span className="muted trace-agent">{info && [agentNameText(info.agent), info.server, info.model].filter(Boolean).join(" · ")}</span>
				<label className="check"><input type="checkbox" checked={errorsOnly} onChange={(event) => setErrorsOnly(event.target.checked)} />{t("Errors only")}</label>
				<label className="check"><input type="checkbox" checked={follow} onChange={(event) => setFollow(event.target.checked)} />{t("Follow latest match")}</label>
				<button type="button" className="btn" onClick={() => setReload((value) => value + 1)}>{t("Reload")}</button>
			</header>
			<div className="trace-filters" role="group" aria-label={t("Trace filters")}>
				<label>{t("Search")}<input className="input" type="search" value={filters.query} onChange={(event) => setFilter("query", event.target.value)} placeholder={t("Task or session ID")} /></label>
				<label>{t("Agent")}<select className="input" value={filters.agent} onChange={(event) => setFilter("agent", event.target.value)}>
					<option value="">{t("All agents")}</option>{optionsFor("agent").map((agent) => <option key={agent}>{agent}</option>)}
				</select></label>
				<label>{t("Model")}<select className="input" value={filters.model} onChange={(event) => setFilter("model", event.target.value)}>
					<option value="">{t("All models")}</option>{optionsFor("model").map((model) => <option key={model}>{model}</option>)}
				</select></label>
				<label>{t("Status")}<select className="input" value={filters.status} onChange={(event) => setFilter("status", event.target.value as TraceFilters["status"])}>
					<option value="">{t("All statuses")}</option><option value="running">{t("Running")}</option><option value="idle">{t("Idle chats")}</option><option value="ended">{t("Ended runs")}</option>
				</select></label>
				<label>{t("Session")}<select className="input" value={filters.session} onChange={(event) => setFilter("session", event.target.value as TraceFilters["session"])}>
					<option value="">{t("All sessions")}</option><option value="current" disabled={!sessionId}>{t("Current chat")}</option><option value="chat">{t("Any chat")}</option><option value="standalone">{t("Standalone runs")}</option>
				</select></label>
				{activeFilters && <button type="button" className="btn" onClick={() => setFilters(noFilters)}>{t("Clear filters")}</button>}
			</div>
			{(listError || detailError) && <div className="tone-bad" role="alert">{listError || detailError}</div>}
			<div className="trace-columns">
				<aside className="trace-runs card" aria-label={t("Runs")}>
					<div className="label">{t("Runs")} {loaded && `· ${filtered.length} ${t("of")} ${runs.length}`}</div>
					{currentChatHidden && <p className="small muted">{t("The current chat is hidden by the filters.")}</p>}
					{sessionId && loaded && !currentChat && <p className="small muted">{t("The current chat has no trace in the recent runs.")}</p>}
					{!loaded && !listError && <p className="muted">{t("Loading traces…")}</p>}
					{loaded && runs.length === 0 && <p className="muted">{t("No runs yet.")}</p>}
					{runs.length > 0 && filtered.length === 0 && <p className="muted">{t("No runs match the filters.")}</p>}
					{filtered.map((run) => <button type="button" key={run.id} className="trace-run" aria-pressed={selected === run.id} onClick={() => { onClearRequestedTrace?.(); setFollow(false); setSelection({ id: run.id, sessionId }); }}>
						<span>{run.task.slice(0, 60) || t(run.sessionId ? "Chat session" : "Agent run")}</span>
						{run.sessionId === sessionId && sessionId && <span className="small">{t("Current chat")}</span>}
						<span className="small muted">{[agentNameText(run.agent), run.model].filter(Boolean).join(" · ")}</span>
						<span className="small muted">{new Date(run.startedAt).toLocaleString()} · {japanese ? `モデル呼び出し ${run.modelCalls} 回` : `${run.modelCalls} model calls`} · {t(traceStatus(run))}{run.reason ? ` (${tMessage(run.reason)})` : ""}{run.sessionId ? ` · ${t("session")} ${run.sessionId}` : ""}</span>
					</button>)}
				</aside>
				{current ? <div className="trace-content">
					<div className="trace-stats">
						{[["Questions", current.info.questions ?? 0], ["Unanswered", current.info.unanswered ?? 0], ["LLM calls", current.info.modelCalls], ["Context (last)", formatTokens(current.contextTokens)], ["Tool errors", current.info.toolErrors], ["Elapsed", formatElapsed(current.elapsedMs)], ...(current.info.tokensPerSec !== undefined ? [["Speed", `${current.info.tokensPerSec} tok/s`]] : [])].map(([label, value]) => <div className="card trace-stat" key={label}><div className="label">{t(String(label))}</div><div>{value}</div></div>)}
					</div>
					{current.verification && <VerificationCard verification={current.verification} />}
					<div className="trace-timeline">
						{rows.length === 0 ? <p className="muted">{t(errorsOnly ? "No errors or guards recorded." : "No events to show yet.")}</p> : rows.map((row) => <TimelineRow key={`${selected}:${row.id}`} row={row} />)}
					</div>
				</div> : selected && !detailError && <p className="muted">{t("Loading timeline…")}</p>}
			</div>
		</section>
	);
}
