import type { SessionEvent } from "../../../src/shared/api.ts";

interface Figures {
	start: number | null;
	end: number | null;
	first: number | null;
	characters: number;
	totalOutput: number;
	baseline: number;
	observed: number | null;
	context: number | null;
	steps: number;
}

export function initialFigures(): Figures {
	return { start: null, end: null, first: null, characters: 0, totalOutput: 0, baseline: 0, observed: null, context: null, steps: 0 };
}

export function recordFigure(state: Figures, event: SessionEvent, time: number): Figures {
	if (event.type === "status") {
		if (event.state === "working" && (state.start === null || state.end !== null)) {
			return { ...initialFigures(), start: time, totalOutput: state.totalOutput, baseline: state.totalOutput, context: state.context };
		}
		if (event.state === "idle" && state.start !== null && state.end === null) return { ...state, end: time };
	}
	if (event.type === "usage") {
		return { ...state, totalOutput: event.outputTokens, characters: 0, context: event.contextTokens, observed: time };
	}
	if (state.start === null || state.end !== null) return state;
	if (event.type === "step") return { ...state, steps: state.steps + 1 };
	if (event.type === "stream") {
		const characters = state.first === null ? 0 : state.characters + event.delta.length;
		return { ...state, first: state.first ?? time, characters, observed: time };
	}
	return state;
}

export function readFigures(state: Figures, time: number) {
	const { start, first, end, observed } = state;
	const seconds = observed !== null && first !== null ? (observed - first) / 1000 : 0;
	const tokens = state.totalOutput - state.baseline + state.characters / 4;
	return {
		// While working: live speed. After the turn: that turn's speed, kept until the next turn starts.
		speed: seconds > 0 ? tokens / seconds : null,
		first: first !== null && start !== null ? (first - start) / 1000 : null,
		context: state.context,
		steps: state.steps,
		elapsed: start === null ? null : Math.max(0, (end ?? time) - start) / 1000,
	};
}

export function formatContextCell(used: number | null, budget: number | null): { text: string; warn: boolean; title: string } {
	const limit = budget ?? 32768;
	return {
		text: used === null ? "—" : `${used.toLocaleString()} / ${limit.toLocaleString()}`,
		warn: used !== null && used > limit * 0.7,
		title: "Estimated as characters / 3",
	};
}
