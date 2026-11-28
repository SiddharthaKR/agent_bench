import { it, expect } from "vitest";
import { boxes, timeX } from "./wave-layout.ts";
it("maps time into the visible span and clips bus boxes", () => {
	expect(timeX(15, 10, 20, 100)).toBe(50);
	expect(boxes([{ time: 0, value: "x" }, { time: 12, value: "0xf" }, { time: 25, value: "0" }], 10, 20)).toEqual([{ start: 10, end: 12, value: "x" }, { start: 12, end: 20, value: "0xf" }]);
});
