import { useEffect, useMemo, useRef, useState } from "react";
import type { Workflow, WorkflowEvent } from "../../../src/shared/api.ts";
import type { EvalComparison, EvalEvent, EvalProblems, EvalRunState } from "../src/eval-types.ts";
import { api, listen } from "../../../web/src/api.ts";
import { applyRunEvent, type RunView } from "../../../web/src/workflows/logic.ts";
import { evalApi, evalEventsUrl } from "./eval-api.ts";
import { evalTotals, evaluationSample } from "./eval-logic.ts";
import { evalRunsApi } from "./results/eval-runs-api.ts";
import { ComparisonResults } from "./ComparisonResults.tsx";

interface Props {
	workflow: Workflow;
	server: string;
	model: string;
	busy: boolean;
	/** Shows one problem's live run in the step cards and graph; undefined gives them back. */
	show: (view: RunView | undefined) => void;
}

type Choice = "sample" | "all" | "pick";
type Change = "" | EvalComparison["kind"];

export function EvalPanel({ workflow, server, model, busy, show }: Props) {
	const [problems, setProblems] = useState<EvalProblems | undefined>();
	const [error, setError] = useState("");
	const [choice, setChoice] = useState<Choice>("sample");
	const [sampleSize, setSampleSize] = useState(5);
	const [ticked, setTicked] = useState<string[]>([]);
	const [filter, setFilter] = useState("");
	const [repeats, setRepeats] = useState(1);
	// Seconds per problem for the whole run; empty keeps the workflow's own step limits.
	const [seconds, setSeconds] = useState("300");
	const [change, setChange] = useState<Change>("");
	const [stepId, setStepId] = useState("");
	const [attachment, setAttachment] = useState("");
	const [attachments, setAttachments] = useState<string[]>([]);
	const [source, setSource] = useState("");
	const [reference, setReference] = useState("");
	const [starting, setStarting] = useState(false);
	const agentSteps = workflow.steps.filter((step) => step.type === "agent" && step.enabled !== false);
	const target = agentSteps.find((step) => step.id === stepId) ?? agentSteps[0];
	const agent = target?.type === "agent" ? target.agent : "";
	const [runId, setRunId] = useState("");
	const [state, setState] = useState<EvalRunState | undefined>();
	const [selected, setSelected] = useState("");
	const events = useRef(new Map<string, WorkflowEvent[]>());
	const [tick, setTick] = useState(0);
	const close = useRef<(() => void) | undefined>(undefined);

	useEffect(() => {
		let cancelled = false;
		evalApi.evalProblems().then((value) => { if (!cancelled) setProblems(value); }, (caught: unknown) => { if (!cancelled) setError(caught instanceof Error ? caught.message : String(caught)); });
		// A run keeps going on the server when this panel is reopened (another workflow, a reload): pick it up again so Stop is there.
		evalRunsApi.list().then((runs) => {
			const live = runs.find((item) => item.status === "running" && item.workflowId === workflow.id);
			if (!cancelled && live && !close.current) follow(live.id);
		}, () => { /* No list: start a new run as before. */ });
		return () => { cancelled = true; close.current?.(); };
	}, []);
	useEffect(() => {
		setAttachments([]);
		setAttachment("");
		if ((change !== "skill" && change !== "mcp") || !agent) return;
		let active = true;
		void api.agent(agent).then((detail) => {
			if (active) setAttachments(change === "skill"
				? detail.skills.filter((item) => !item.global || item.enabled).map((item) => item.name)
				: detail.mcp.filter((item) => item.enabled && !item.missing).map((item) => item.name));
		}, (caught: unknown) => { if (active) setError(caught instanceof Error ? caught.message : String(caught)); });
		return () => { active = false; };
	}, [agent, change]);

	// The step cards follow the chosen problem, or the one running now.
	const focus = selected || state?.problems.find((item) => item.status === "running")?.key || "";
	const focusedProblem = state?.problems.find((item) => item.key === focus);
	useEffect(() => {
		if (!runId || !focus) return;
		let view: RunView = { id: `${runId}/${focus}`, workflow, folder: focusedProblem?.workspace ?? state?.folder ?? "", lines: {} };
		for (const event of events.current.get(focus) ?? []) view = applyRunEvent(view, event);
		show(view);
	}, [runId, focus, tick]);

	const all = useMemo(() => problems ? [...new Set([...problems.dev, ...problems.heldout])].sort() : [], [problems]);
	const chosen = problems ? choice === "sample" ? evaluationSample(change ? { dev: problems.dev, heldout: [] } : problems, sampleSize) : choice === "all" ? all : all.filter(name => ticked.includes(name)) : [];
	const running = state?.status === "running";
	const locked = running || starting;
	const totals = state ? evalTotals(state) : [];
	const runCount = chosen.length * repeats;
	const secondsOk = !seconds.trim() || (Number.isInteger(Number(seconds)) && Number(seconds) >= 1 && Number(seconds) <= 7200);
	const comparison: EvalComparison | undefined = !target || !change ? undefined
		: change === "skill" ? attachment ? { kind: change, stepId: target.id, skill: attachment } : undefined
		: change === "mcp" ? attachment ? { kind: change, stepId: target.id, serverName: attachment } : undefined
		: source.trim() && reference.trim() ? { kind: change, stepId: target.id, source, text: reference } : undefined;

	function follow(id: string) {
		setRunId(id);
		close.current = listen<EvalEvent>(evalEventsUrl(id), (event) => {
			if (event.type === "eval") {
				setState(event.state);
				// Redraw only when a problem starts or finishes, not on every streamed token.
				setTick((value) => value + 1);
			} else {
				const list = events.current.get(event.key) ?? [];
				list.push(event.event);
				events.current.set(event.key, list);
			}
		});
	}

	async function start() {
		setError("");
		setStarting(true);
		try {
			close.current?.();
			events.current = new Map();
			setSelected("");
			setState(undefined);
			const { id } = await evalApi.startEval({ workflowId: workflow.id, server, model, problems: chosen, repeats, ...(seconds.trim() ? { seconds: Number(seconds) } : {}), comparison });
			follow(id);
		} catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); }
		finally { setStarting(false); }
	}

	if (!problems) return <section className="card wf-eval"><span className="label">Run on VerilogEval</span><p className="muted">{error || "Loading problems…"}</p></section>;
	const shown = all.filter((name) => name.toLowerCase().includes(filter.toLowerCase()));
	const selectRun = (key: string) => setSelected(key === selected ? "" : key);
	return <section className="card wf-eval">
		<div className="wf-row wf-between"><span className="label">Run on VerilogEval</span>{state && <span className="small muted mono">{state.folder}</span>}</div>
		{agentSteps.length > 0 && <details className="wf-eval-compare-options">
			<summary>Compare variants</summary>
			<div className="wf-row">
				<label>Change to test<select className="input" disabled={locked} value={change} onChange={(event) => setChange(event.target.value as Change)}>
					<option value="">Single run</option><option value="skill">Skill on vs. off</option><option value="mcp">MCP server on vs. off</option><option value="rag">RAG excerpt</option><option value="memory">Memory snapshot</option>
				</select></label>
				{change && <label>Agent step<select className="input" disabled={locked} value={target?.id ?? ""} onChange={(event) => setStepId(event.target.value)}>
					{agentSteps.map((step) => <option value={step.id} key={step.id}>{step.name}</option>)}
				</select></label>}
				{(change === "skill" || change === "mcp") && <label>{change === "skill" ? "Skill" : "MCP server"}<select className="input" disabled={locked} value={attachment} onChange={(event) => setAttachment(event.target.value)}>
					<option value="">{change === "skill" ? "Choose a skill" : "Choose an attached MCP server"}</option>{attachments.map((name) => <option key={name}>{name}</option>)}
				</select></label>}
			</div>
			{(change === "rag" || change === "memory") && <div className="wf-eval-reference">
				<label>Source label<input className="input" maxLength={180} disabled={locked} value={source} onChange={(event) => setSource(event.target.value)} /></label>
				<label>{change === "rag" ? "Frozen retrieval excerpt" : "Frozen project notes"}<textarea className="input" rows={3} maxLength={12000} disabled={locked} value={reference} onChange={(event) => setReference(event.target.value)} /></label>
			</div>}
		</details>}
		<div className="wf-row wf-eval-controls">
			{([["sample", change ? "Dev sample" : "Quick check"], ["all", `All tasks (${all.length})`], ["pick", `Choose tasks (${ticked.length})`]] as const).map(([value, label]) => <button type="button" key={value} className="btn wf-choice" aria-pressed={choice === value} disabled={locked} onClick={() => setChoice(value)}>{label}</button>)}
			{choice === "sample" && <label className="wf-eval-repeats">Tasks<input className="input" type="number" min={1} max={change ? problems.dev.length : all.length} value={change ? Math.min(sampleSize, problems.dev.length) : sampleSize} disabled={locked} onChange={event => setSampleSize(Math.max(1, Math.min(all.length, Number(event.target.value) || 1)))} /></label>}
			<label className="wf-eval-repeats">Repeats<input className="input" type="number" min={1} max={10} value={repeats} disabled={locked} onChange={(event) => setRepeats(Math.max(1, Math.min(10, Number(event.target.value) || 1)))} /></label>
			<label className="wf-eval-repeats" title="Time limit for each agent and raw step in this run. Empty: the workflow's own limits.">Seconds per problem<input className="input" type="number" min={1} max={7200} placeholder="workflow" value={seconds} disabled={locked} onChange={(event) => setSeconds(event.target.value)} /></label>
			<button type="button" className={`btn ${running ? "btn-danger" : "btn-primary"}`} disabled={starting || (!running && (busy || !chosen.length || !secondsOk || (!!change && !comparison)))} onClick={running ? () => void evalApi.stopEval(runId) : () => void start()}>{running ? "Stop" : change ? `Compare ${runCount} pair${runCount === 1 ? "" : "s"}` : `Run ${runCount} problem run${runCount === 1 ? "" : "s"}`}</button>
		</div>
		{!secondsOk && <div className="small tone-bad">Seconds per problem must be a whole number from 1 to 7200, or empty for the workflow's own limits.</div>}
		{choice === "pick" && !locked && <div className="wf-eval-pick">
			<div className="wf-row"><input className="input" placeholder="Filter, e.g. fsm" value={filter} onChange={(event) => setFilter(event.target.value)} /><button type="button" className="btn btn-ghost" onClick={() => setTicked([...new Set([...ticked, ...shown])])}>Tick shown</button><button type="button" className="btn btn-ghost" onClick={() => setTicked([])}>Clear</button></div>
			<div className="wf-eval-list">{shown.map((name) => <label className="check" key={name}><input type="checkbox" checked={ticked.includes(name)} onChange={(event) => setTicked(event.target.checked ? [...ticked, name] : ticked.filter((item) => item !== name))} /><span className="mono small">{name}</span></label>)}</div>
		</div>}
		{!workflow.steps.some((step) => step.type === "judge") && <div className="small muted">This workflow has no VerilogEval judge step, so the runs get no verdict. Add one to score them.</div>}
		{error && <div role="alert" className="tone-bad">{error}</div>}
		{state && <>
			{state.comparison ? <ComparisonResults state={state} focus={focus} onSelect={selectRun} /> : <>
			<div className="wf-counts">{totals.map((total) => <div className="card wf-stat" key={total.id}><span className="small muted">{total.name}</span><strong>{total.pass} correct · {Math.max(0, total.judged - total.pass)} wrong</strong><span className="small muted">{total.judged} judged</span></div>)}<div className="card wf-stat"><span className="small muted">Problems</span><strong>{state.problems.filter((item) => item.status === "done").length} of {state.problems.length} {state.status === "running" ? "· running" : `· ${state.status}`}</strong></div></div>
			{state.error && <div role="alert" className="tone-bad">{state.error}</div>}
			<div className="wf-eval-table" role="table">
				<div className="wf-eval-row wf-eval-head" role="row"><span role="columnheader">Problem</span>{state.judges.map((judge) => <span role="columnheader" key={judge.id}>{judge.name}</span>)}<span role="columnheader">Seconds</span></div>
				{state.problems.map((item) => <button type="button" role="row" key={item.key} className={`btn btn-ghost wf-eval-row ${focus === item.key ? "wf-eval-focus" : ""}`} aria-pressed={focus === item.key} onClick={() => setSelected(item.key === selected ? "" : item.key)}>
					<span className="mono small">{item.key}</span>
					{state.judges.map((judge) => { const verdict = item.verdicts[judge.id]; return <span key={judge.id} className={verdict === "PASS" ? "tone-ok" : verdict ? "tone-bad" : "muted"}>{verdict ?? (item.status === "running" ? "running…" : item.status === "waiting" ? "waiting" : "—")}</span>; })}
					<span className="small muted">{item.seconds ? item.seconds.toFixed(0) : ""}</span>
				</button>)}
			</div>
			</>}
			{state.comparison && state.error && <div role="alert" className="tone-bad">{state.error}</div>}
		</>}
	</section>;
}
