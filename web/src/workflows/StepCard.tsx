import { useEffect, useId, useState } from "react";
import type { AgentInfo, AgentStep, CommandStep, CsvPlotStep, ResearchStep, ServerInfo, SpecialStep, StepRun, WorkflowStep } from "../../../src/shared/api.ts";
import type { NetResult } from "../../../src/shared/net.ts";
import { PlotChart } from "../work/PlotChart.tsx";
import { NetResultCard } from "../work/NetResultCard.tsx";
import { getEvalPlugin } from "../eval-plugin.ts";
import { api } from "../api.ts";
import { WorkflowStepEvidence } from "./WorkflowStepEvidence.tsx";
import { changeStepType, commandToText, parseCommand, setAgentRetrySetting, setAgentSetting, setStepSwitch, setStepTools, stepDetail, stepKind, stepStatus } from "./logic.ts";
import { formatOnFail } from "./uses.ts";

interface Props {
	step: WorkflowStep;
	index: number;
	steps: WorkflowStep[];
	agents: AgentInfo[];
	servers: ServerInfo[];
	runServer?: string;
	result?: StepRun;
	showResult?: boolean;
	folder?: string;
	taskText?: string;
	wiresharkButton?: boolean;
	/** Factory workflows keep retry/fallback and failure-routing controls in the Factory panel. */
	factory?: boolean;
	line?: string;
	open: boolean;
	canResume: boolean;
	busy: boolean;
	toggle: () => void;
	change: (step: WorkflowStep) => void;
	move: (direction: number) => void;
	remove: () => void;
	resume: () => void;
	register: (element: HTMLElement | null) => void;
}

function CommandField({ command, change }: { command: string[]; change: (command: string[]) => void }) {
	const [text, setText] = useState(() => commandToText(command));
	return <label className="wf-wide">Command
		<input className="input mono" value={text} onChange={(event) => {
			setText(event.target.value);
			change(parseCommand(event.target.value));
		}} onBlur={() => setText(commandToText(command))} />
	</label>;
}

export function RetryOptions({ step, servers, runServer, busy, change }: Pick<Props, "servers" | "runServer" | "busy" | "change"> & { step: AgentStep }) {
	const modelListId = useId();
	const [open, setOpen] = useState(false);
	const [catalog, setCatalog] = useState<{ server: string; models: string[] }>();
	const primaryServer = step.server ?? runServer;
	const server = step.retry?.server ?? primaryServer;
	const configuredModel = servers.find(entry => entry.id === server)?.model;
	useEffect(() => {
		if (!open || !server || busy) return;
		let active = true;
		void api.serverModels(server).then(result => {
			if (active) setCatalog({ server, models: result.models });
		}, () => {
			if (active) setCatalog({ server, models: configuredModel ? [configuredModel] : [] });
		});
		return () => { active = false; };
	}, [server, configuredModel, open, busy]);
	const models = catalog?.server === server ? catalog?.models ?? [] : configuredModel ? [configuredModel] : [];
	return <details className="wf-wide" onToggle={event => setOpen(event.currentTarget.open)}>
		<summary className="small muted">Retry &amp; fallback options</summary>
		<div className="wf-editor">
			<label>Fallback server<select className="input" value={step.retry?.server ?? ""} onChange={event => {
				const choice = event.target.value;
				const next = setAgentRetrySetting(step, "server", choice);
				change((choice || primaryServer) === server ? next : setAgentRetrySetting(next, "model", ""));
			}}>
				<option value="">Same as primary</option>
				{step.retry?.server && !servers.some(entry => entry.id === step.retry?.server) && <option value={step.retry.server}>{step.retry.server}</option>}
				{servers.map(entry => <option key={entry.id} value={entry.id}>{entry.id}</option>)}
			</select></label>
			<label>Fallback model<input className="input" list={modelListId} placeholder={step.retry?.server ? "Fallback server default" : "Same as primary"} value={step.retry?.model ?? ""} onChange={event => change(setAgentRetrySetting(step, "model", event.target.value))} /></label>
			<datalist id={modelListId}>{models.map(model => <option key={model} value={model} />)}</datalist>
			<label>Retry time limit, seconds<input className="input" type="number" min={1} placeholder="Use step limit" value={step.retry?.maxSeconds ?? ""} onChange={event => change(setAgentRetrySetting(step, "maxSeconds", event.target.value))} /></label>
			<p className="small muted wf-wide">When a failure route retries this step, use the fallback after a timeout, no saved change, or a repeated check failure.</p>
		</div>
	</details>;
}

export function StepCard(props: Props) {
	const { step, index, steps, result, change } = props;
	const status = stepStatus(result?.status, step.enabled);
	const onFailText = formatOnFail(step, steps);
	const editorId = `wf-editor-${step.id}`;
	return <section ref={props.register} className={`card wf-step wf-step-${result?.status ?? "waiting"}`}>
		<button type="button" className="btn btn-ghost wf-step-header" aria-expanded={props.open} aria-controls={editorId} onClick={props.toggle}>
			<span className="muted">{index + 1}</span>
			<span className="wf-step-heading"><span>{step.name}</span> <span className="pill">{stepKind(step)}</span>
				<span className="mono muted wf-ellipsis">{stepDetail(step)}</span>
			</span>
			<span className={status.tone}>{status.text}</span><span aria-hidden="true">{props.open ? "▴" : "▾"}</span>
		</button>
		<div className="wf-step-body">
			<div className="small muted">{step.type === "judge" ? "Records the verdict; never sends it back to the agent" : onFailText ?? "If it fails: stop and ask me"}{step.once ? " · runs only once" : ""}{step.afterFailure ? " · runs only after a failure" : ""}{step.pause ? " · pauses for me after" : ""}</div>
			{(result?.server || result?.model) && <div className="small muted mono">{[result.server, result.model].filter(Boolean).join(" · ")}</div>}
			{props.showResult !== false && result && (result.text !== status.text || result.failureEvidence || result.repairEdits?.length) && <WorkflowStepEvidence result={result} folder={props.folder} />}
			{(() => {
				const ext = result as (StepRun & { netResult?: NetResult; netResults?: NetResult[] }) | undefined;
				const list = ext?.netResults ?? (ext?.netResult ? [ext.netResult] : []);
				return list.map((nr, idx) => <NetResultCard key={`${nr.id}:${idx}`} result={nr} folder={props.folder} task={props.taskText} wiresharkButton={props.wiresharkButton} />);
			})()}
			{result?.plotData && <PlotChart data={result.plotData} folder={props.folder} />}
			{result?.status === "running" && props.line && <div className="small muted wf-live">{props.line}</div>}
			{props.canResume && <button type="button" className="btn" disabled={props.busy} onClick={props.resume}>Run from this step</button>}
			{props.open && <fieldset id={editorId} className="wf-editor" disabled={props.busy} aria-label={`Edit step ${index + 1}`}>
				<label>Step name<input className="input" value={step.name} onChange={(event) => change({ ...step, name: event.target.value })} /></label>
				<label className="check"><input type="checkbox" checked={step.enabled !== false} onChange={event => change(setStepSwitch(step, "enabled", event.target.checked))} />Step enabled</label>
				<label>Type<select className="input" value={step.type} onChange={(event) => change(changeStepType(step, event.target.value as WorkflowStep["type"], props.agents[0]?.id ?? ""))}><option value="agent">Agent step, uses the model</option><option value="command">Command step, no model</option><option value="csv_plot">CSV plot, no model</option><option value="research">Research (read-only)</option>{(getEvalPlugin() !== null || step.type === "raw" || step.type === "judge") && <><option value="raw">Raw model, VerilogEval only</option><option value="judge">VerilogEval judge, no model</option></>}</select></label>
				{step.type === "agent" ? (() => { const agentStep = step as AgentStep; return <>
					<label>Agent<select className="input" value={agentStep.agent} onChange={(event) => change(setStepTools({ ...agentStep, agent: event.target.value }, []))}>
						{!props.agents.some((agent) => agent.id === agentStep.agent) && <option value={agentStep.agent}>{agentStep.agent || "Choose an agent"}</option>}
						{props.agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name} ({agent.id})</option>)}
					</select></label>
					{(() => {
						const available = props.agents.find((agent) => agent.id === agentStep.agent)?.tools ?? [];
						const active = agentStep.tools ?? [];
						const remaining = available.filter((tool) => !active.includes(tool));
						return <div className="wf-wide">
							<span className="label">Tools</span>
							<div className="wf-row">
								{active.length === 0
									? <span className="small muted">All agent tools ({available.length})</span>
									: active.map((tool) => <button key={tool} type="button" className="btn btn-ghost mono small" title={`Remove ${tool}`} onClick={() => change(setStepTools(agentStep, active.filter((name) => name !== tool)))}>{tool} ×</button>)}
								{remaining.length > 0 && <select className="input wf-tool-select" aria-label="Add tool" value="" onChange={(event) => {
									if (event.target.value) change(setStepTools(agentStep, [...active, event.target.value]));
								}}>
									<option value="">+ Add tool…</option>
									{remaining.map((tool) => <option key={tool} value={tool}>{tool}</option>)}
								</select>}
								{active.length > 0 && <button type="button" className="btn btn-ghost small" onClick={() => change(setStepTools(agentStep, []))}>Reset</button>}
							</div>
						</div>;
					})()}
					<label className="wf-wide">Task<textarea className="input" rows={3} value={agentStep.task} onChange={(event) => change({ ...agentStep, task: event.target.value })} /></label>
					<details className="wf-wide">
						<summary className="small muted">Model &amp; lookup options</summary>
						<div className="wf-editor">
							<label>Server<select className="input" value={agentStep.server ?? ""} onChange={(event) => { const { server: _, ...rest } = agentStep; change(event.target.value ? { ...rest, server: event.target.value } : rest); }}>
								<option value="">(run's server)</option>
								{agentStep.server && !props.servers.some((s) => s.id === agentStep.server) && <option value={agentStep.server}>{agentStep.server}</option>}
								{props.servers.map((s) => <option key={s.id} value={s.id}>{s.id} ({s.model})</option>)}
							</select></label>
							<label>Model<input className="input" placeholder="server default" value={agentStep.model ?? ""} onChange={(event) => change(setAgentSetting(agentStep, "model", event.target.value))} /></label>
							<label>Temperature<input className="input" type="number" step={0.1} placeholder="server default" value={agentStep.temperature ?? ""} onChange={(event) => change(setAgentSetting(agentStep, "temperature", event.target.value))} /></label>
							<label>Most tool calls<input className="input" type="number" min={1} max={200} placeholder="agent default" value={agentStep.maxTurns ?? ""} onChange={(event) => change(setAgentSetting(agentStep, "maxTurns", event.target.value))} /></label>
							<label>Time limit, seconds<input className="input" type="number" min={1} placeholder="run default" value={agentStep.maxSeconds ?? ""} onChange={(event) => change(setAgentSetting(agentStep, "maxSeconds", event.target.value))} /></label>
							<label>Knowledge lookup<select className="input" value={agentStep.research?.policy ?? "off"} onChange={(event) => {
								const policy = event.target.value === "when_needed" ? "when_needed" : "off";
								if (policy === "off") { const { research: _, ...rest } = agentStep; change(rest); }
								else change({ ...agentStep, research: { policy: "when_needed", tools: agentStep.research?.tools ?? ["read_file", "repo_map"] } });
							}}><option value="off">Off (default)</option><option value="when_needed">When needed (read-only)</option></select></label>
						</div>
						{!props.factory && <RetryOptions step={agentStep} servers={props.servers} runServer={props.runServer} busy={props.busy} change={change} />}
					</details>
				</>; })() : step.type === "research" ? (() => {
					const rStep = step as ResearchStep;
					const allowed = ["web_search", "web_fetch", "knowledge_search", "read_file", "repo_map", "ip_search", "ip_pins", "ip_params"];
					const active = rStep.tools ?? [];
					return <>
						<label className="wf-wide">Research query<input className="input" placeholder="What should the read-only researcher check?" value={rStep.query} onChange={(event) => change({ ...rStep, query: event.target.value })} /></label>
						<div className="wf-wide"><span className="label">Read-only search tools</span><div className="wf-row">{allowed.map((tool) => <label className="check" key={tool}><input type="checkbox" checked={active.includes(tool)} onChange={(event) => change({ ...rStep, tools: event.target.checked ? [...active, tool] : active.filter((t) => t !== tool) })} /><span className="mono small">{tool}</span></label>)}</div></div>
					</>;
				})() : step.type === "judge" ? (() => { const judgeStep = step as SpecialStep; return <>
					<label>File to judge<input className="input mono" placeholder="{design}" value={judgeStep.file ?? ""} onChange={(event) => { const { file: _, ...rest } = judgeStep; change(event.target.value ? { ...rest, file: event.target.value } : rest); }} /></label>
					<label>Server<select className="input" value={judgeStep.server ?? ""} onChange={(event) => { const { server: _, ...rest } = judgeStep; change(event.target.value ? { ...rest, server: event.target.value } : rest); }}>
						<option value="">(run's server)</option>
						{judgeStep.server && !props.servers.some((s) => s.id === judgeStep.server) && <option value={judgeStep.server}>{judgeStep.server}</option>}
						{props.servers.map((s) => <option key={s.id} value={s.id}>{s.id} ({s.model})</option>)}
					</select></label>
					<div className="small muted wf-wide">Runs the problem's hidden test in a folder the agents never see. Only in a VerilogEval run.</div>
				</>; })() : step.type === "raw" ? (() => { const rawStep = step as SpecialStep; return <>
					<label>Write the answer to<input className="input mono" placeholder="{design}" value={rawStep.file ?? ""} onChange={(event) => { const { file: _, ...rest } = rawStep; change(event.target.value ? { ...rest, file: event.target.value } : rest); }} /></label>
					<label>Model<input className="input" placeholder="server default" value={rawStep.model ?? ""} onChange={(event) => { const { model: _, ...rest } = rawStep; change(event.target.value.trim() ? { ...rest, model: event.target.value } : rest); }} /></label>
					<label>Time limit, seconds<input className="input" type="number" min={1} placeholder="120" value={rawStep.maxSeconds ?? ""} onChange={(event) => { const { maxSeconds: _, ...rest } = rawStep; change(event.target.value ? { ...rest, maxSeconds: Number(event.target.value) } : rest); }} /></label>
					<div className="small muted wf-wide">One request with the benchmark's own prompt; no tools, no retries. Only in a VerilogEval run.</div>
				</>; })() : step.type === "csv_plot" ? (() => { const plotStep = step as CsvPlotStep; return <>
					<label>CSV file<input className="input mono" placeholder="results/out.csv" value={plotStep.path} onChange={(event) => change({ ...plotStep, path: event.target.value })} /></label>
					<label>Plot type<select className="input" value={plotStep.plotType ?? "line"} onChange={(event) => change({ ...plotStep, plotType: event.target.value as CsvPlotStep["plotType"] })}><option value="line">Line</option><option value="step">Step</option><option value="scatter">Scatter</option></select></label>
					<label>Columns to plot<input className="input mono" placeholder="a, b" value={plotStep.columns.join(", ")} onChange={(event) => change({ ...plotStep, columns: event.target.value.split(",").map((c) => c.trim()).filter(Boolean) })} /></label>
					<label>X column<input className="input mono" placeholder="sample index" value={plotStep.xColumn ?? ""} onChange={(event) => { const { xColumn: _, ...rest } = plotStep; change(event.target.value.trim() ? { ...rest, xColumn: event.target.value.trim() } : rest); }} /></label>
					<label>Golden CSV<input className="input mono" placeholder="optional overlay" value={plotStep.golden ?? ""} onChange={(event) => { const { golden: _, ...rest } = plotStep; change(event.target.value.trim() ? { ...rest, golden: event.target.value } : rest); }} /></label>
					<label>Y min<input className="input" type="number" value={plotStep.yMin ?? ""} onChange={(event) => { const { yMin: _, ...rest } = plotStep; change(event.target.value ? { ...rest, yMin: Number(event.target.value) } : rest); }} /></label>
					<label>Y max<input className="input" type="number" value={plotStep.yMax ?? ""} onChange={(event) => { const { yMax: _, ...rest } = plotStep; change(event.target.value ? { ...rest, yMax: Number(event.target.value) } : rest); }} /></label>
					<label className="check wf-wide"><input type="checkbox" checked={plotStep.grid !== false} onChange={(event) => change({ ...plotStep, grid: event.target.checked })} />Show grid</label>
				</>; })() : (() => { const cmdStep = step as CommandStep; const usingProject = cmdStep.projectCommand !== undefined; return <>
					<label>Run<select className="input" value={usingProject ? "project" : "inline"} onChange={(event) => {
						if (event.target.value === "project") {
							const { command: _, ...rest } = cmdStep;
							change({ ...rest, projectCommand: "" });
						} else {
							const { projectCommand: _, ...rest } = cmdStep;
							change({ ...rest, command: [] });
						}
					}}>
						<option value="inline">Custom command</option>
						<option value="project">Command from project.json</option>
					</select></label>
					<label>Time limit, seconds<input className="input" type="number" min={1} value={cmdStep.timeoutSec ?? ""} onChange={(event) => change({ ...cmdStep, timeoutSec: event.target.value ? Number(event.target.value) : undefined })} /></label>
					<label className="check wf-wide"><input type="checkbox" checked={cmdStep.expectFailure ?? false} onChange={(event) => change({ ...cmdStep, expectFailure: event.target.checked })} />Expect failure (reproducer must fail)</label>
					{usingProject
						? <label className="wf-wide">Project command name<input className="input mono" placeholder="sim" value={cmdStep.projectCommand ?? ""} onChange={(event) => { const { command: _, ...rest } = cmdStep; change({ ...rest, projectCommand: event.target.value }); }} /></label>
						: <CommandField command={cmdStep.command ?? []} change={(command) => { const { projectCommand: _, ...rest } = cmdStep; change({ ...rest, command }); }} />}
				</>; })()}
				{(step.adapter || step.inputs?.length || step.outputs?.length) && <div className="wf-wide wf-row">
					{step.adapter && <span className="pill warn">Adapter</span>}
					{(step.inputs ?? []).map((port) => <span key={`in:${port.name}`} className="pill mono small">In: {port.name} ({port.kind}){port.stageAs ? ` → ${port.stageAs}` : ""}</span>)}
					{(step.outputs ?? []).map((port) => <span key={`out:${port.name}`} className="pill mono small">Out: {port.name} ({port.kind}){port.path ? ` = ${port.path}` : ""}</span>)}
				</div>}
				{props.result?.research && <div className="wf-wide small muted">
					<strong>Research: {props.result.research.status}</strong> — {props.result.research.reason}
					{props.result.research.sourcesSearched.length > 0 && <> · Sources: <span className="mono">{props.result.research.sourcesSearched.join(", ")}</span></>}
					{props.result.research.references.length > 0 && <> · Refs: <span className="mono">{props.result.research.references.join(", ")}</span></>}
				</div>}
				<details className="wf-wide">
					<summary className="small muted">Flow &amp; retry options</summary>
					<div className="wf-editor">
						{step.type !== "judge" && <label>If it fails<select className="input" value={step.onFail?.goTo ?? ""} onChange={(event) => {
							if (event.target.value) change({ ...step, onFail: { maxRounds: 3, ...step.onFail, goTo: event.target.value } });
							else { const { onFail: _, ...rest } = step; change(rest); }
						}}><option value="">Stop and ask me</option>{steps.slice(0, index + 1).map((item, n) => <option key={item.id} value={item.id}>Go back to step {n + 1}: {item.name}</option>)}</select></label>}
						{step.onFail && <label>Most rounds<select className="input" value={step.onFail.maxRounds} onChange={(event) => change({ ...step, onFail: { ...step.onFail!, maxRounds: Number(event.target.value) } })}>{[1, 2, 3, 5].map((n) => <option key={n} value={n}>{n}</option>)}</select></label>}
						{!props.factory && step.type === "command" && step.onFail && steps.slice(0, index + 1).some(item => item.id === step.onFail?.goTo) &&
							<label className="check wf-wide"><input type="checkbox" checked={step.onFail.routeByOutput ?? false} onChange={event => change({ ...step, onFail: { ...step.onFail!, routeByOutput: event.target.checked } })} />Prefer the agent that owns the file named by the failure</label>}
						<label className="check wf-wide"><input type="checkbox" checked={step.pause ?? false} onChange={(event) => change({ ...step, pause: event.target.checked })} />Pause for me after this step</label>
						<label className="check wf-wide"><input type="checkbox" checked={step.once ?? false} onChange={(event) => change({ ...step, once: event.target.checked })} />Run only once, keep the result in later rounds</label>
						<label className="check wf-wide"><input type="checkbox" checked={step.afterFailure ?? false} onChange={(event) => change({ ...step, afterFailure: event.target.checked })} />Run only after a check fails</label>
					</div>
				</details>
				<div className="wf-row wf-wide"><button type="button" className="btn" disabled={index === 0} onClick={() => props.move(-1)}>Move up</button><button type="button" className="btn" disabled={index === steps.length - 1} onClick={() => props.move(1)}>Move down</button><button type="button" className="btn btn-danger" onClick={props.remove}>Remove step</button></div>
			</fieldset>}
		</div>
	</section>;
}
