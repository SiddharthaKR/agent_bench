import { useEffect, useRef } from "react";
import { Markdown } from "../markdown.tsx";
import type {
	DraftNewCommand,
	DraftWorkflowRequest,
	DraftWorkflowResponse,
	PlanWorkflowRequest,
	PlanWorkflowResponse,
	Workflow,
	WorkflowPlanMessage,
} from "../../../src/shared/api.ts";

export interface DraftNewCommandState extends DraftNewCommand {
	accepted: boolean;
}

export interface DraftState {
	workflow: Workflow;
	newCommands: DraftNewCommandState[];
	server: string;
	notice?: string;
}

export const OPEN_WORKFLOW_DRAFT_EVENT = "ab:open-workflow-draft";

async function requestWorkflowDesign<T>(path: string, request: DraftWorkflowRequest | PlanWorkflowRequest, signal?: AbortSignal): Promise<T> {
	const response = await fetch(path, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(request),
		signal,
	});
	const data = (await response.json().catch(() => ({}))) as { error?: string };
	if (!response.ok) throw new Error(data.error ?? `The server answered ${response.status}.`);
	return data as T;
}

export function draftWorkflowApi(request: DraftWorkflowRequest, signal?: AbortSignal): Promise<DraftWorkflowResponse> {
	return requestWorkflowDesign("/api/workflows/draft", request, signal);
}

export function planWorkflowApi(request: PlanWorkflowRequest, signal?: AbortSignal): Promise<PlanWorkflowResponse> {
	return requestWorkflowDesign("/api/workflows/plan", request, signal);
}

export const PLAN_MESSAGE_LIMIT = 6000;

export function recentPlanningMessages(messages: readonly WorkflowPlanMessage[]): WorkflowPlanMessage[] {
	const recent = messages.slice(messages.length % 2 === 0 ? -24 : -25)
		.map(({ role, content }) => ({ role, content: content.slice(0, PLAN_MESSAGE_LIMIT) }));
	let length = recent.reduce((sum, message) => sum + message.content.length, 0);
	while (length > 16000) {
		const oldest = recent.splice(0, 2);
		length -= oldest[0]!.content.length + oldest[1]!.content.length;
	}
	return recent;
}

export function reviewedDraftGoal(messages: readonly WorkflowPlanMessage[], instruction: string, context?: string): string {
	if (!messages.length && !context) return instruction.trim();
	return [
		"Build a workflow from the discussion below. Treat assistant replies as suggestions. Prioritize user requirements and the latest instruction.",
		...messages.map(({ role, content }) => `${role === "user" ? "User" : "AI suggestion"}: ${content}`),
		...(context ? [`Current workflow for reference:\n${context}`] : []),
		...(instruction.trim() ? [`Latest user instruction: ${instruction.trim()}`] : []),
	].join("\n\n");
}

export function WorkflowPlanThread({ messages }: { messages: readonly WorkflowPlanMessage[] }) {
	const thread = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (thread.current) thread.current.scrollTop = thread.current.scrollHeight;
	}, [messages]);
	return messages.length > 0 && <div ref={thread} className="wf-plan-thread" role="log" aria-label="Workflow planning chat" tabIndex={0}>
		{messages.map((message, index) => <div className="wf-plan-message" key={index}>
			<strong className="small">{message.role === "user" ? "You" : "AI"}</strong>
			{message.role === "assistant" ? <Markdown text={message.content} /> : <div className="wf-plan-user">{message.content}</div>}
		</div>)}
	</div>;
}

export function createDraftState(
	workflow: Workflow,
	newCommands: DraftNewCommand[],
	server = "",
	notice?: string,
	existingWorkflowIds: readonly string[] = [],
): DraftState {
	const usedIds = new Set(existingWorkflowIds);
	const baseId = workflow.id.slice(0, 64) || "workflow";
	let id = baseId;
	for (let suffix = 2; usedIds.has(id); suffix += 1) {
		const tag = `-${suffix}`;
		id = `${baseId.slice(0, 64 - tag.length)}${tag}`;
	}
	return {
		workflow: { ...structuredClone(workflow), id },
		newCommands: newCommands.map((cmd) => ({ ...cmd, accepted: false })),
		server,
		...(notice ? { notice } : {}),
	};
}

export function acceptDraftCommand(draft: DraftState, name: string): DraftState {
	return {
		...draft,
		newCommands: draft.newCommands.map((cmd) => cmd.name === name ? { ...cmd, accepted: true } : cmd),
	};
}

export function removeDraftCommand(draft: DraftState, name: string): DraftState {
	return {
		...draft,
		newCommands: draft.newCommands.filter((cmd) => cmd.name !== name),
		workflow: {
			...draft.workflow,
			steps: draft.workflow.steps.map((step) =>
				step.type === "command" && step.projectCommand === name
					? { ...step, projectCommand: "" }
					: step),
		},
	};
}

export interface DraftTemplate {
	id: string;
	label: string;
	prompt: string;
}

export const BYO_DRAFT_TEMPLATES: readonly DraftTemplate[] = [
	{
		id: "byo-rtl-sim",
		label: "BYO RTL + Sim",
		prompt: "Build a workflow for my project: agent fpga edits rtl/top.sv (keep sim/tb.sv protected), then run compile and simulation checks and retry up to 3 rounds on failure.",
	},
	{
		id: "parallel-branch",
		label: "Parallel + Branch",
		prompt: "Run RTL prep and testbench prep in parallel, join them into simulation as soon as both pass, run a lint lane in parallel, and add an on_fail diagnosis branch.",
	},
	{
		id: "debug-repro-fix",
		label: "Debug: Reproduce → Fix",
		prompt: "First reproduce the failure in rtl/design.sv using sim/tb_debug.sv (expect failure, protect rtl/design.sv), then repair rtl/design.sv and pass sim/tb_debug.sv.",
	},
	{
		id: "stage-adapt",
		label: "Stage / Adapt Interface",
		prompt: "Connect rtl/capture.sv to a check expecting rtl/top.sv: stage or adapt the interface, compile with iverilog -g2012, and verify with vvp.",
	},
];

export function DraftPromptHelper({
	folder,
	agents,
	disabled,
	onPick,
}: {
	folder: string;
	agents: readonly string[];
	disabled?: boolean;
	onPick: (prompt: string) => void;
}) {
	return (
		<div className="wf-draft-helper">
			<div className="wf-row">
				<span className="small muted">Quick starters:</span>
				{BYO_DRAFT_TEMPLATES.map((tpl) => (
					<button
						key={tpl.id}
						type="button"
						className="btn btn-ghost small"
						disabled={disabled}
						onClick={() => onPick(tpl.prompt)}
					>
						{tpl.label}
					</button>
				))}
			</div>
			<details>
				<summary className="small muted">How to ask &amp; what to provide for your project</summary>
				<div className="small muted wf-draft-tips">
					<div><strong>1. Files &amp; ports:</strong> Name your RTL, testbench, or script paths (e.g. <code>rtl/top.sv</code>, <code>sim/tb.sv</code>) and any files to protect.</div>
					<div><strong>2. Tools &amp; checks:</strong> Name the command or <code>project.json</code> script that proves pass/fail (e.g. <code>iverilog</code> + <code>vvp</code>, <code>sim_loopback</code>).</div>
					<div><strong>3. Flow &amp; agents:</strong> Say which agent edits what, plus any parallel lanes, retries, or <code>on_pass</code>/<code>on_fail</code> branches.</div>
					<div><strong>Current project:</strong> <code>{folder}</code> · <strong>Agents:</strong> <code>{agents.join(", ") || "none"}</code></div>
				</div>
			</details>
		</div>
	);
}

export function discardDraftState(_draft: DraftState): undefined {
	return undefined;
}

export async function saveDraftWorkflow(
	draft: DraftState,
	deps: {
		saveWorkflow: (workflow: Workflow) => Promise<void>;
		addCommand: (cmd: { name: string; run: string; label?: string }) => Promise<unknown>;
	},
): Promise<void> {
	const newCommands = new Map(draft.newCommands.map((cmd) => [cmd.name, cmd]));
	for (const step of draft.workflow.steps) {
		if (step.type !== "command") continue;
		const hasInlineCommand = Boolean(step.command?.length && step.command[0]?.trim());
		if (hasInlineCommand) {
			if (step.projectCommand?.trim()) throw new Error(`Command step “${step.name}” cannot use both an inline command and a project command.`);
			continue;
		}
		const name = step.projectCommand?.trim();
		if (!name) throw new Error(`Command step “${step.name}” has no command. Restore a command or remove the step before saving.`);
		const command = newCommands.get(name);
		if (command && !command.accepted) throw new Error(`Accept or remove the new command “${name}” before saving.`);
	}
	for (const cmd of draft.newCommands) {
		if (!cmd.accepted) continue;
		await deps.addCommand({
			name: cmd.name,
			run: cmd.command,
			label: cmd.description || cmd.name,
		});
	}
	await deps.saveWorkflow(draft.workflow);
}

export function DraftBanner({
	draft,
	busy,
	onAccept,
	onRemove,
	onSave,
	onDiscard,
	onRestore,
}: {
	draft: DraftState;
	busy: boolean;
	onAccept: (name: string) => void;
	onRemove: (name: string) => void;
	onSave: () => void;
	onDiscard: () => void;
	onRestore?: () => void;
}) {
	return (
		<div className="wf-draft-banner" role="region" aria-label="Workflow draft">
			<div className="wf-row wf-between">
				<div className="wf-row">
					<span className="pill warn">Draft — not saved</span>
					<span className="small muted">Review the steps below. Save writes the workflow and accepted commands; Discard drops it.</span>
				</div>
				<div className="wf-row">
					<button type="button" className="btn btn-primary small" disabled={busy} onClick={onSave}>Save</button>
					{onRestore && <button type="button" className="btn btn-ghost small" disabled={busy} onClick={onRestore}>Restore previous draft</button>}
					<button type="button" className="btn btn-ghost small" disabled={busy} onClick={onDiscard}>Discard</button>
				</div>
			</div>
			{draft.newCommands.length > 0 && (
				<div className="wf-draft-commands">
					<div className="label">New project commands</div>
					{draft.newCommands.map((cmd) => (
						<div key={cmd.name} className="wf-draft-command">
							<div className="wf-draft-command-info">
								<span className="mono">{cmd.name}</span>
								<span className="small muted">{cmd.description}</span>
								<code className="mono small">{cmd.command}</code>
							</div>
							<div className="wf-row">
								{cmd.accepted
									? <span className="pill ok">Accepted</span>
									: <button type="button" className="btn btn-primary small" disabled={busy} onClick={() => onAccept(cmd.name)}>Accept</button>}
								<button type="button" className="btn btn-ghost small" disabled={busy} onClick={() => onRemove(cmd.name)}>Remove</button>
							</div>
						</div>
					))}
				</div>
			)}
		</div>
	);
}
