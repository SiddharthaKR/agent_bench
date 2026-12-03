import type { SessionEvent } from "../../../src/shared/api.ts";
import type { WalkthroughItem } from "./safety.ts";

export type FeedItem =
	| (Extract<SessionEvent, { id: string }> & { turn?: number; plan?: boolean })
	| WalkthroughItem;
export const COMMAND_OUTPUT_TOOLS = new Set(["compile", "lint", "run_sim", "run_shell", "host_run", "host_start", "host_logs"]);
export interface WorkState {
	items: FeedItem[];
	status: "idle" | "working" | "waiting";
	stream: string;
	files: string[];
	usage: Extract<SessionEvent, { type: "usage" }> | null;
	output: Extract<SessionEvent, { type: "step" }> | null;
	speculativeActive: boolean;
}

export function initialState(): WorkState {
	return { items: [], status: "idle", stream: "", files: [], usage: null, output: null, speculativeActive: false };
}

export function reduce(state: WorkState, event: SessionEvent | { type: "reset" }): WorkState {
	switch (event.type) {
		case "reset": return initialState();
		case "status": return { ...state, status: event.state };
		case "stream": return { ...state, stream: state.stream + event.delta };
		case "file": return { ...state, files: state.files.includes(event.path) ? state.files : [...state.files, event.path] };
		case "usage": return { ...state, usage: event };
		case "speculative": return { ...state, speculativeActive: event.active };
		default: {
			// A proposal shares its id with the step it belongs to, so the type is part of the identity.
			// Some servers reuse tool-call ids every turn: steps and proposals only update within the current turn.
			const from = event.type === "step" || event.type === "proposal" ? Math.max(0, state.items.map((item) => item.type).lastIndexOf("user")) : 0;
			const found = state.items.slice(from).findIndex((item) => item.id === event.id && item.type === event.type);
			const index = found < 0 ? -1 : found + from;
			const items = [...state.items];
			if (index < 0) items.push(event);
			else items[index] = event;
			const output = event.type === "step" && COMMAND_OUTPUT_TOOLS.has(event.tool) && event.result
				&& !["running", "waiting"].includes(event.status) ? event : state.output;
			return { ...state, items, output, stream: ["step", "agent", "user"].includes(event.type) ? "" : state.stream };
		}
	}
}

export type ProposalEvent = Extract<SessionEvent, { type: "proposal" }>;

/** A command proposal (shell, host, remote, agent) is approved in the chat. A missing kind is an older file edit. */
export function isCommandProposal(item: { type: string; kind?: string }): boolean {
	return item.type === "proposal" && item.kind === "command";
}

/** Pending file edits, oldest first. Each is shown on its own editor tab, never over another file. */
export function pendingEdits(items: FeedItem[]): ProposalEvent[] {
	return items.filter((item): item is ProposalEvent => item.type === "proposal" && item.kind !== "command" && item.state === "pending");
}

/** The command proposal waiting on this step, if any (a proposal shares its id with its step). */
export function pendingCommandFor(items: FeedItem[], stepId: string): ProposalEvent | undefined {
	return items.find((item): item is ProposalEvent => item.type === "proposal" && item.kind === "command" && item.id === stepId && item.state === "pending");
}
