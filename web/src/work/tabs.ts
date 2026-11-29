export interface TabDoc {
	folder?: string;
	path: string;
	text: string;
	saved: string;
	conflict: boolean;
	kind?: "text" | "image" | "diff" | "wave" | "netResult";
	diffTarget?: string;
	focus?: number;
	revision?: number;
}

export const IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"] as const;

export function isImagePath(filePath: string): boolean {
	const lower = filePath.toLowerCase();
	return IMAGE_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

export interface TabState {
	tabs: TabDoc[];
	active: string | null;
}

export const MAX_TABS = 12;

export function emptyTabs(): TabState {
	return { tabs: [], active: null };
}

export function isDirty(tab: TabDoc): boolean {
	return (!tab.kind || tab.kind === "text") && tab.text !== tab.saved;
}

export function activateTab(state: TabState, path: string): TabState {
	if (!state.tabs.some((t) => t.path === path)) return state;
	return { ...state, active: path };
}

export function openTab(state: TabState, doc: TabDoc, options?: { replaceActive?: boolean }): TabState {
	const base = options?.replaceActive && state.active !== doc.path
		? { ...state, tabs: state.tabs.filter((tab) => tab.path !== state.active) }
		: state;
	const existing = base.tabs.find((t) => t.path === doc.path);
	if (existing) return { ...base, active: doc.path };
	let tabs = base.tabs;
	if (tabs.length >= MAX_TABS) {
		const oldestSaved = tabs.findIndex((t) => !isDirty(t));
		if (oldestSaved >= 0) tabs = [...tabs.slice(0, oldestSaved), ...tabs.slice(oldestSaved + 1)];
	}
	return { ...base, tabs: [...tabs, doc], active: doc.path };
}

export function closeTab(state: TabState, path: string): TabState {
	const index = state.tabs.findIndex((t) => t.path === path);
	if (index < 0) return state;
	const tabs = [...state.tabs.slice(0, index), ...state.tabs.slice(index + 1)];
	if (state.active !== path) return { ...state, tabs };
	const next = tabs[index] ?? tabs[index - 1] ?? null;
	return { tabs, active: next ? next.path : null };
}

/** The unsaved tab the user is switching away from, which must be saved now (its auto-save timer stops when it is not shown). A tab with a conflict is never saved automatically. */
export function leavingUnsaved(state: TabState, nextPath: string): string | null {
	const leaving = state.tabs.find((tab) => tab.path === state.active);
	return leaving && leaving.path !== nextPath && isDirty(leaving) && !leaving.conflict ? leaving.path : null;
}
