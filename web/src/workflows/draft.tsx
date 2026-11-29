import type {
	DraftNewCommand,
	DraftWorkflowRequest,
	DraftWorkflowResponse,
	Workflow,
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

export async function draftWorkflowApi(request: DraftWorkflowRequest, signal?: AbortSignal): Promise<DraftWorkflowResponse> {
	const response = await fetch("/api/workflows/draft", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(request),
		signal,
	});
	const data = (await response.json().catch(() => ({}))) as { error?: string };
	if (!response.ok) throw new Error(data.error ?? `The server answered ${response.status}.`);
	return data as DraftWorkflowResponse;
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
}: {
	draft: DraftState;
	busy: boolean;
	onAccept: (name: string) => void;
	onRemove: (name: string) => void;
	onSave: () => void;
	onDiscard: () => void;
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
