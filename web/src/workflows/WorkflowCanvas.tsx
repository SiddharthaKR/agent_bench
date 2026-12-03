import { useState } from "react";
import type { StepRun, WorkflowStep } from "../../../src/shared/api.ts";
import { stepDetail, stepKind, stepStatus } from "./logic.ts";
import "./WorkflowCanvas.css";

interface WorkflowCanvasProps {
	steps: WorkflowStep[];
	results: StepRun[];
	open: (id: string) => void;
	connect?: (from: string, to: string) => void;
	annotate?: (id: string) => string | undefined;
	mode?: "sequence" | "parallel";
}

function executionStages(steps: WorkflowStep[]) {
	const stages: WorkflowStep[][] = [];
	for (const step of steps) {
		const last = stages.at(-1);
		const group = step.parallel?.trim();
		if (last && group && last[0]?.parallel?.trim() === group) last.push(step);
		else stages.push([step]);
	}
	return stages;
}

export function WorkflowCanvas({ steps, results, open, connect, annotate, mode = "sequence" }: WorkflowCanvasProps) {
	const [sourceId, setSourceId] = useState<string>();
	const source = connect ? steps.find((step) => step.id === sourceId) : undefined;
	const stepsById = new Map(steps.map((step) => [step.id, step]));
	const resultsById = new Map(results.map((result) => [result.stepId, result]));

	function finishConnection(target: string) {
		if (!source || source.id === target || !connect) return;
		connect(source.id, target);
		setSourceId(undefined);
	}

	return <section className="card wf-canvas" aria-label="Workflow graph" onKeyDown={(event) => {
		if (event.key === "Escape" && source) {
			event.stopPropagation();
			setSourceId(undefined);
		}
	}}>
		<div className="wf-canvas-heading">
			<span className="label">Execution flow</span>
			{connect && steps.length > 1 && <div className="wf-canvas-help small muted">
				<span role="status">{source
					? mode === "parallel" ? `Choose a neighboring step to run with ${source.name}.` : `Choose an input to place it after ${source.name}.`
					: mode === "parallel" ? "Connect neighboring steps to run them together." : "Select or drag an output to an input to change execution order."}</span>
				{source && <button type="button" className="btn btn-ghost" onClick={() => setSourceId(undefined)}>Cancel connection</button>}
			</div>}
		</div>
		{steps.length === 0 && <p className="muted">Add a step to start the workflow.</p>}
		<ol className="wf-canvas-stages">
			{executionStages(steps).map((stage, index) => {
				const parallel = stage.length > 1;
				return <li key={stage[0]!.id} className="wf-canvas-stage">
					{index > 0 && <span className="wf-canvas-arrow" aria-hidden="true" />}
					<div className={parallel ? "wf-canvas-group" : undefined}>
						{parallel && <div className="wf-canvas-group-title">
							<strong>{stage[0]!.parallel?.trim()}</strong>
							<span className="small muted">Runs in parallel and joins before the next stage</span>
						</div>}
						<div className="wf-canvas-nodes">
							{stage.map((step) => {
								const result = resultsById.get(step.id);
								const status = stepStatus(result?.status, step.enabled);
								const note = annotate?.(step.id);
								const afterFailure = "afterFailure" in step && step.afterFailure === true;
								const retry = step.onFail;
								const target = retry && stepsById.get(retry.goTo);
								const canChooseTarget = Boolean(source && source.id !== step.id);
								return <div className="wf-canvas-node" key={step.id}>
									{connect && steps.length > 1 && <button
										type="button"
										className="wf-canvas-port"
										data-highlighted={canChooseTarget}
										aria-disabled={!canChooseTarget}
										aria-label={`Execution input for ${step.name}`}
										onClick={() => finishConnection(step.id)}
										onDragOver={(event) => {
											if (canChooseTarget) {
												event.preventDefault();
												event.dataTransfer.dropEffect = "move";
											}
										}}
										onDrop={(event) => {
											if (!canChooseTarget || event.dataTransfer.getData("application/x-workflow-step") !== source?.id) return;
											event.preventDefault();
											finishConnection(step.id);
										}}
									>In</button>}
									<button type="button" className="btn btn-ghost wf-canvas-open" aria-label={`Open step: ${step.name}`} onClick={() => open(step.id)}>
										<span className="wf-canvas-kind small muted">{stepKind(step)}</span>
										<strong>{step.name}</strong>
										<span className="small muted">{stepDetail(step)}</span>
										{(result || step.enabled === false) && <span className={`small ${status.tone}`}>
											{status.text}
											{result && result.round > 0 && ` · Round ${result.round}`}
											{result && result.ms > 0 && ` · ${(result.ms / 1000).toFixed(1)} s`}
										</span>}
									</button>
									{(step.pause || step.once || afterFailure || retry || note) && <div className="wf-canvas-notes small">
										{step.pause && <span>Pauses for review</span>}
										{step.once && <span>Runs once</span>}
										{afterFailure && <span>Runs after failure</span>}
										{retry && <span className="wf-canvas-retry">
											On failure, go to {target?.name ?? retry.goTo} · max {retry.maxRounds} rounds
										</span>}
										{note && <span>{note}</span>}
									</div>}
									{connect && steps.length > 1 && <button
										type="button"
										className="wf-canvas-port"
										aria-label={`Execution output for ${step.name}`}
										aria-pressed={source?.id === step.id}
										draggable
										onClick={() => setSourceId(source?.id === step.id ? undefined : step.id)}
										onDragStart={(event) => {
											event.dataTransfer.effectAllowed = "move";
											event.dataTransfer.setData("application/x-workflow-step", step.id);
											setSourceId(step.id);
										}}
										onDragEnd={() => setSourceId(undefined)}
									>Out</button>}
								</div>;
							})}
						</div>
					</div>
				</li>;
			})}
		</ol>
	</section>;
}
