import { expect, it } from "vitest";
import { formatContextCell, initialFigures, recordFigure, readFigures } from "./figures.ts";

const working = { type: "status", state: "working" } as const;
const stream = { type: "stream", kind: "text", delta: "abcd" } as const;
const usage = (outputTokens: number) => ({ type: "usage", modelCalls: 1, contextTokens: 24, outputTokens } as const);

it("leaves missing figures empty and counts each step event", () => {
	expect(readFigures(initialFigures(), 0)).toMatchObject({ speed: null, elapsed: null, first: null, context: null });
	const start = recordFigure(initialFigures(), working, 100);
	const step = { type: "step", id: "a", status: "running", tool: "read", target: "a", thinking: "", call: "", result: "" } as const;
	const update = recordFigure(recordFigure(start, step, 200), { ...step, status: "ok" }, 300);
	expect(readFigures(update, 1100)).toMatchObject({ elapsed: 1, steps: 2 });
});

it("times the first stream, estimates speed and keeps the last speed at idle", () => {
	let state = recordFigure(initialFigures(), working, 0);
	state = recordFigure(state, stream, 1000);
	state = recordFigure(state, stream, 2000);
	expect(readFigures(state, 2000)).toMatchObject({ speed: 1, first: 1 });
	state = recordFigure(state, { type: "status", state: "idle" }, 3000);
	// After the turn the cell keeps the last speed (shown as "(last)") instead of a dash.
	expect(readFigures(state, 8000)).toMatchObject({ elapsed: 3, speed: 1, first: 1 });
});

it("uses cumulative usage deltas and starts a fresh timer on the next turn", () => {
	let state = recordFigure(initialFigures(), usage(80), 0);
	state = recordFigure(state, working, 1000);
	state = recordFigure(state, stream, 2000);
	state = recordFigure(state, usage(88), 4000);
	expect(readFigures(state, 4000)).toMatchObject({ speed: 4, first: 1, context: 24 });
	state = recordFigure(state, stream, 5000);
	expect(readFigures(state, 5000).speed).toBe(3);
	state = recordFigure(state, { type: "status", state: "idle" }, 5000);
	state = recordFigure(state, working, 7000);
	expect(readFigures(state, 7000)).toMatchObject({ speed: null, first: null, elapsed: 0, steps: 0 });
});

it("formats context cell as used / budget with default 32768 and warns above 70%", () => {
	expect(formatContextCell(null, null)).toEqual({ text: "—", warn: false, title: "Estimated as characters / 3" });
	expect(formatContextCell(700, 1000)).toEqual({ text: "700 / 1,000", warn: false, title: "Estimated as characters / 3" });
	expect(formatContextCell(701, 1000)).toEqual({ text: "701 / 1,000", warn: true, title: "Estimated as characters / 3" });
	expect(formatContextCell(1000, null)).toEqual({ text: "1,000 / 32,768", warn: false, title: "Estimated as characters / 3" });
});
