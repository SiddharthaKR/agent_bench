import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../settings.tsx";
import { WorkScreen } from "./WorkScreen.tsx";

const harness = vi.hoisted(() => ({
	effects: [] as Array<() => unknown>,
	shown: vi.fn(), fold: vi.fn(), resize: vi.fn(), flush: vi.fn(),
	folded: true, width: 0,
}));
vi.mock("react", async (original) => ({
	...await original<typeof import("react")>(),
	useEffect: (effect: () => unknown) => { harness.effects.push(effect); },
	useLayoutEffect: () => {},
}));
vi.mock("./BottomPanel.tsx", () => ({ BottomPanel: () => null }));
vi.mock("./Editor.tsx", () => ({ Editor: () => null }));
vi.mock("./Separator.tsx", () => ({
	Separator: () => null,
	usePanel: (panel: string) => ({ panel, width: panel === "tree" ? harness.width : 300, resize: harness.resize }),
}));
vi.mock("./useFile.ts", () => ({ useFile: () => ({ tabs: [], active: null, document: null, flush: harness.flush }) }));
vi.mock("./panel-visibility.tsx", async (original) => ({
	...await original<typeof import("./panel-visibility.tsx")>(),
	usePanelsOpen: () => ({ open: { files: false }, folded: { files: harness.folded }, setOpen: harness.shown, toggleFold: harness.fold }),
}));

let listener: (event: { detail: unknown }) => void;
beforeEach(() => {
	vi.clearAllMocks();
	harness.effects = [];
	harness.folded = true;
	harness.width = 0;
	harness.flush.mockResolvedValue(undefined);
	vi.stubGlobal("window", {
		addEventListener: (name: string, callback: typeof listener) => { if (name === "agent-bench:open-folder") listener = callback; },
		removeEventListener: vi.fn(),
	});
});
afterEach(() => vi.unstubAllGlobals());

function mount(folder = "/old") {
	const setFolder = vi.fn();
	renderToStaticMarkup(createElement(WorkScreen, {
		folder, setFolder, agent: "general", server: "local", model: "model",
		config: { agents: [], servers: [], defaultFolder: folder }, settings: DEFAULT_SETTINGS,
	}));
	// Run the actual folder listener effect without starting unrelated network/session effects.
	const effect = harness.effects.find(effect => effect.toString().includes("agent-bench:open-folder"));
	expect(effect).toBeDefined();
	effect!();
	return setFolder;
}

it.each(["/new", "/old"])("bench opens hidden, folded and collapsed Files even for %s", async folder => {
	const setFolder = mount();
	listener({ detail: folder });
	await vi.waitFor(() => expect(setFolder).toHaveBeenCalledWith(folder));
	expect(harness.shown).toHaveBeenCalledWith("files", true);
	expect(harness.fold).toHaveBeenCalledWith("files");
	expect(harness.resize).toHaveBeenCalledWith(null);
});

it("does not toggle an expanded tree closed or reset an existing sidebar width", async () => {
	harness.folded = false;
	harness.width = 420;
	const setFolder = mount();
	listener({ detail: "/new" });
	await vi.waitFor(() => expect(setFolder).toHaveBeenCalledWith("/new"));
	expect(harness.shown).toHaveBeenCalledWith("files", true);
	expect(harness.fold).not.toHaveBeenCalled();
	expect(harness.resize).not.toHaveBeenCalled();
});

it("does not open another folder if flushing unsaved files fails", async () => {
	harness.flush.mockRejectedValue(new Error("save failed"));
	const setFolder = mount();
	listener({ detail: "/new" });
	await new Promise(resolve => setTimeout(resolve, 0));
	expect(setFolder).not.toHaveBeenCalled();
	expect(harness.shown).not.toHaveBeenCalled();
});
