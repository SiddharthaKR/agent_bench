import { useRef, useState, type PointerEvent } from "react";
import type { StepRun, WorkflowStep } from "../../../src/shared/api.ts";
import { stepDetail, stepKind, stepStatus } from "./logic.ts";
import "./WorkflowCanvas.css";

interface WorkflowCanvasProps {
	steps: WorkflowStep[];
	results: StepRun[];
	open: (id: string) => void;
	selectedId?: string;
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

export function WorkflowCanvas({ steps, results, open, selectedId, connect, annotate, mode = "sequence" }: WorkflowCanvasProps) {
	const [sourceId, setSourceId] = useState<string>();
	const canvas = useRef<HTMLElement>(null);
	const dragStart = useRef<{ id: string; pointer: number; x: number; y: number; moved: boolean } | undefined>(undefined);
	const [drag, setDrag] = useState<{ id: string; x1: number; y1: number; x2: number; y2: number; target?: string }>();
	const source = connect ? steps.find((step) => step.id === (drag?.id ?? sourceId)) : undefined;
	const stepsById = new Map(steps.map((step) => [step.id, step]));
	const resultsById = new Map(results.map((result) => [result.stepId, result]));

	function finishConnection(target: string) {
		if (!source || source.id === target || !connect) return;
		connect(source.id, target);
		setSourceId(undefined);
	}

	function inputUnderPointer(event: PointerEvent<HTMLButtonElement>): string | undefined {
		const port = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLButtonElement>("[data-canvas-input]");
		return port && canvas.current?.contains(port) ? port.dataset.canvasInput : undefined;
	}

	function beginDrag(event: PointerEvent<HTMLButtonElement>, id: string) {
		if (!connect || !event.isPrimary || event.button !== 0) return;
		dragStart.current = { id, pointer: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
		event.currentTarget.setPointerCapture(event.pointerId);
	}

	function moveDrag(event: PointerEvent<HTMLButtonElement>) {
		const start = dragStart.current;
		const container = canvas.current?.getBoundingClientRect();
		if (!start || start.pointer !== event.pointerId || !container) return;
		if (!start.moved && Math.hypot(start.x - event.clientX, start.y - event.clientY) < 5) return;
		start.moved = true;
		const port = event.currentTarget.getBoundingClientRect();
		const target = inputUnderPointer(event);
		setDrag({
			id: start.id,
			x1: port.left + port.width / 2 - container.left,
			y1: port.top + port.height / 2 - container.top,
			x2: event.clientX - container.left,
			y2: event.clientY - container.top,
			target: target === start.id ? undefined : target,
		});
	}

	function clearDrag() {
		dragStart.current = undefined;
		setDrag(undefined);
	}

	function endDrag(event: PointerEvent<HTMLButtonElement>) {
		const start = dragStart.current;
		if (!start || start.pointer !== event.pointerId) return;
		const target = start.moved ? inputUnderPointer(event) : undefined;
		clearDrag();
		if (start.moved) {
			setSourceId(undefined);
			if (target && target !== start.id) connect?.(start.id, target);
		} else {
			setSourceId((previous) => previous === start.id ? undefined : start.id);
		}
	}

	return <section ref={canvas} className="wf-canvas" aria-label="Workflow graph" onKeyDown={(event) => {
		if (event.key === "Escape" && source) {
			event.stopPropagation();
			clearDrag();
			setSourceId(undefined);
		}
	}}>
		{connect && drag && <svg className="wf-canvas-drag-line" aria-hidden="true">
			<line x1={drag.x1} y1={drag.y1} x2={drag.x2} y2={drag.y2} />
		</svg>}
		<div className="wf-canvas-heading">
			<span className="label">Execution flow</span>
			{connect && steps.length > 1 && <div className="wf-canvas-help small muted">
				<span role="status">{source
					? mode === "parallel" ? `Choose a neighboring step to run with ${source.name}.` : `Choose an input to place it after ${source.name}.`
					: mode === "parallel" ? "Connect neighboring steps to run them together." : "Select or drag an output to an input to change execution order."}</span>
				{source && <button type="button" className="btn btn-ghost" onClick={() => setSourceId(undefined)}>Cancel connection</button>}
			</div>}
		</div>
		{steps.length === 0 && <p className="wf-canvas-empty muted">Add a step to start the workflow.</p>}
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
								return <div className="wf-canvas-node" key={step.id} data-selected={selectedId === step.id ? "true" : undefined}>
									{connect && steps.length > 1 && <button
										type="button"
										className="wf-canvas-port"
										data-canvas-input={step.id}
										data-highlighted={canChooseTarget}
										data-drop-target={drag?.target === step.id}
										aria-disabled={!canChooseTarget}
										aria-label={`Execution input for ${step.name}`}
										onClick={() => finishConnection(step.id)}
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
									{(step.pause || step.once || afterFailure || retry || note || step.dependsOn?.length || step.condition) && <div className="wf-canvas-notes small">
										{step.dependsOn?.length ? <span>After: {step.dependsOn.map((id) => stepsById.get(id)?.name ?? id).join(" + ")}{step.condition ? ` (${step.condition})` : ""}</span> : null}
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
										onClick={(event) => {
											if (event.detail === 0) setSourceId((previous) => previous === step.id ? undefined : step.id);
										}}
										onPointerDown={(event) => beginDrag(event, step.id)}
										onPointerMove={moveDrag}
										onPointerUp={endDrag}
										onPointerCancel={clearDrag}
										onLostPointerCapture={clearDrag}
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
