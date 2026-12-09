import type { AgentStep, CommandStep, FactoryFact, ServerInfo, Workflow, WorkflowFactory, WorkflowStep } from "../../../src/shared/api.ts";
import type { FactoryRunState } from "../../../src/shared/factory.ts";
import { RetryOptions } from "./StepCard.tsx";

interface Props {
	workflow: Workflow;
	/** Evidence from the latest run, used to show what each board fact resolved to. */
	run?: Pick<FactoryRunState, "facts" | "missingFacts">;
	servers: ServerInfo[];
	runServer?: string;
	disabled: boolean;
	change: (workflow: Workflow) => void;
}

/** Sets or clears one factory field; undefined removes it so the default applies. */
export function setFactoryField<K extends keyof WorkflowFactory>(workflow: Workflow, key: K, value: WorkflowFactory[K] | undefined): Workflow {
	const factory = { ...workflow.factory! };
	if (value === undefined) delete factory[key]; else factory[key] = value;
	return { ...workflow, factory };
}

export function setStepFlag(step: WorkflowStep, key: "cheapFirst", value: boolean): WorkflowStep {
	const { [key]: _, ...rest } = step as AgentStep;
	return value ? { ...rest, [key]: true } as AgentStep : rest as AgentStep;
}

export function setStepVcd(step: CommandStep, value: string): CommandStep {
	const { vcd: _, ...rest } = step;
	return value.trim() ? { ...rest, vcd: value } : rest;
}

/** Same rule as the step card: only a command that goes back to an earlier step can route by output. */
export function canRouteByOutput(step: WorkflowStep, steps: WorkflowStep[]): boolean {
	const index = steps.indexOf(step);
	return step.type === "command" && !!step.onFail && steps.slice(0, index + 1).some(item => item.id === step.onFail?.goTo);
}

export function FactoryPanel({ workflow, run, servers, runServer, disabled, change }: Props) {
	const factory = workflow.factory;
	if (!factory) return null;
	const facts = factory.facts ?? [];
	const replaceStep = (next: WorkflowStep) => change({ ...workflow, steps: workflow.steps.map(item => item.id === next.id ? next : item) });
	const setFacts = (next: FactoryFact[]) => change(setFactoryField(workflow, "facts", next.length ? next : undefined));
	const editFact = (index: number, patch: Partial<FactoryFact>) => setFacts(facts.map((fact, n) => n === index ? { ...fact, ...patch } : fact));
	const resolved = (id: string) => run?.facts?.find(fact => fact.id === id);
	const missing = (id: string) => run?.missingFacts?.includes(id) ?? false;
	const projectFacts = (run?.facts ?? []).filter(fact => !facts.some(own => own.id === fact.id));
	const agents = workflow.steps.filter((step): step is AgentStep => step.type === "agent");
	const commands = workflow.steps.filter((step): step is CommandStep => step.type === "command");
	return <section className="card wf-panel-card" aria-label="Factory settings">
		<strong>Factory</strong>
		<fieldset className="wf-row" disabled={disabled}>
			<label>Mode
				<select className="input" aria-label="Factory mode" value={factory.mode ?? "checkpointed"} onChange={event => change(setFactoryField(workflow, "mode", event.target.value === "yolo" ? "yolo" : "checkpointed"))}>
					<option value="checkpointed">Checkpointed</option><option value="yolo">Unattended</option>
				</select>
			</label>
			<label className="check"><input type="checkbox" aria-label="Error hints" checked={factory.errorHints !== false} onChange={event => change(setFactoryField(workflow, "errorHints", event.target.checked ? undefined : false))} />Error hints</label>
			<label>Time scale
				<input className="input" type="number" min={0.25} step={0.25} aria-label="Time scale" placeholder="server profile" value={factory.timeScale ?? ""} onChange={event => change(setFactoryField(workflow, "timeScale", event.target.value === "" ? undefined : Number(event.target.value)))} />
			</label>
			<label className="check"><input type="checkbox" aria-label="Disable thinking" checked={factory.think === false} onChange={event => change(setFactoryField(workflow, "think", event.target.checked ? false : undefined))} />Disable thinking</label>
		</fieldset>
		{(agents.length > 0 || commands.length > 0) && <fieldset className="wf-editor" disabled={disabled} aria-label="Factory steps">
			{agents.map(step => <div key={step.id} className="wf-wide">
				<label className="check"><input type="checkbox" aria-label={`Try one plain attempt first: ${step.name}`} checked={step.cheapFirst ?? false} onChange={event => replaceStep(setStepFlag(step, "cheapFirst", event.target.checked))} />{step.name}: try one plain attempt first</label>
				<RetryOptions step={step} servers={servers} runServer={runServer} busy={disabled} change={next => replaceStep(next)} />
			</div>)}
			{commands.map(step => <div key={step.id} className="wf-wide wf-row">
				<span>{step.name}</span>
				{canRouteByOutput(step, workflow.steps) && <label className="check"><input type="checkbox" aria-label={`Send failures to the file's owner: ${step.name}`} checked={step.onFail?.routeByOutput ?? false} onChange={event => replaceStep({ ...step, onFail: { ...step.onFail!, routeByOutput: event.target.checked } })} />Send failures to the file's owner</label>}
				<label>Waveform file (VCD)<input className="input mono" aria-label={`Waveform file: ${step.name}`} placeholder="from project.json" value={step.vcd ?? ""} onChange={event => replaceStep(setStepVcd(step, event.target.value))} /></label>
			</div>)}
		</fieldset>}
		<fieldset className="wf-editor" disabled={disabled} aria-label="Board facts">
			<span className="label wf-wide">Board facts</span>
			{facts.map((fact, index) => <div key={index} className="wf-wide wf-row">
				<input className="input mono" aria-label={`Fact ${index + 1} id`} placeholder="id" value={fact.id} onChange={event => editFact(index, { id: event.target.value })} />
				<input className="input mono" aria-label={`Fact ${index + 1} source file`} placeholder="source file" value={fact.source} onChange={event => editFact(index, { source: event.target.value })} />
				<input className="input mono" aria-label={`Fact ${index + 1} pattern`} placeholder="pattern with one (group)" value={fact.pattern} onChange={event => editFact(index, { pattern: event.target.value })} />
				<span className="small muted">{resolved(fact.id) ? <code>{resolved(fact.id)!.value}</code> : missing(fact.id) ? "missing" : ""}</span>
				<button type="button" className="btn btn-ghost small" aria-label={`Remove fact ${fact.id || index + 1}`} onClick={() => setFacts(facts.filter((_, n) => n !== index))}>Remove</button>
			</div>)}
			{projectFacts.map(fact => <div key={fact.id} className="wf-wide small muted">{fact.id} (project.json): <code>{fact.value}</code></div>)}
			<div className="wf-wide"><button type="button" className="btn btn-dashed small" onClick={() => setFacts([...facts, { id: "", source: "", pattern: "" }])}>Add fact</button></div>
		</fieldset>
	</section>;
}
