import { expect, it, vi } from "vitest";
import { useFile } from "./useFile.ts";
import { api } from "../api.ts";

// Retain refs across two renders and run folder cleanup at the same point React does.
const refs: { current: unknown }[] = [];
let index = 0;
const effects: (() => void | (() => void))[] = [];
vi.mock("react", () => ({
	useRef(value: unknown) { return refs[index++] ??= { current: value }; },
	useState(init: () => unknown) {
		let value = init();
		return [value, (next: any) => { value = typeof next === "function" ? next(value) : next; }];
	},
	useCallback: (fn: unknown) => fn,
	useEffect: (fn: () => void) => effects.push(fn),
}));

it("flushes both dirty tabs to their original folder during a folder change", async () => {
	vi.spyOn(api, "readFile").mockResolvedValue({ text: "old" });
	const write = vi.spyOn(api, "writeFile").mockResolvedValue(undefined as never);
	const file = useFile("first", vi.fn());
	const cleanup = effects[1]!();
	await file.open("one.v");
	file.edit("one");
	await file.open("two.v");
	file.edit("two");
	await file.save("one.v");
	file.activate("one.v");
	file.edit("latest");
	index = 0;
	useFile("second", vi.fn());
	if (cleanup) cleanup();
	await vi.waitFor(() => expect(write).toHaveBeenCalledWith("first", "one.v", "latest"));
	expect(write.mock.calls.every(([folder]) => folder === "first")).toBe(true);
});
