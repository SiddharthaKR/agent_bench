import type { SessionEvent } from "../../../src/shared/api.ts";
import type { WalkthroughItem } from "./safety.ts";

export type FeedItem =
	| (Extract<SessionEvent, { id: string }> & { turn?: number; plan?: boolean })
	| WalkthroughItem;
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
			const index = state.items.findIndex((item) => item.id === event.id && item.type === event.type);
			const items = [...state.items];
			if (index < 0) items.push(event);
			else items[index] = event;
			const output = event.type === "step" && ["compile", "run_sim"].includes(event.tool)
				&& !["running", "waiting"].includes(event.status) ? event : state.output;
			return { ...state, items, output, stream: ["step", "agent", "user"].includes(event.type) ? "" : state.stream };
		}
	}
}
