export type SplitDirection = "right" | "down";
export type FocusDirection = "left" | "right" | "up" | "down";

export type SplitNode =
	| { type: "pane"; paneId: string; shellId: string }
	| { type: "split"; id: string; direction: SplitDirection; ratio: number; first: SplitNode; second: SplitNode };

export interface TerminalTab {
	id: string;
	title: string;
	root: SplitNode;
	activePaneId: string;
}

export interface TerminalLayoutState {
	tabs: TerminalTab[];
	activeTabId: string | null;
	nextNumber: number;
}

export type TerminalLayoutAction =
	| { type: "openTab"; tabId: string; paneId: string; shellId: string; titleBase: string }
	| { type: "selectTab"; tabId: string }
	| { type: "closeTab"; tabId: string }
	| { type: "focusPane"; tabId: string; paneId: string }
	| { type: "splitPane"; tabId: string; paneId: string; direction: SplitDirection; newPaneId: string; newShellId: string; splitId: string }
	| { type: "closePane"; tabId: string; paneId: string }
	| { type: "moveFocus"; tabId: string; direction: FocusDirection }
	| { type: "setRatio"; tabId: string; splitId: string; ratio: number }
	| { type: "pruneDeadShells"; liveShellIds: ReadonlySet<string> }
	| { type: "restore"; state: TerminalLayoutState };

export type TerminalShortcutAction =
	| "split-right"
	| "split-down"
	| "focus-left"
	| "focus-right"
	| "focus-up"
	| "focus-down"
	| "close-pane"
	| "copy"
	| "paste";

const MAX_PANES_PER_TAB = 4;

export function initialTerminalLayout(): TerminalLayoutState {
	return { tabs: [], activeTabId: null, nextNumber: 1 };
}

export function countPanes(node: SplitNode): number {
	if (node.type === "pane") return 1;
	return countPanes(node.first) + countPanes(node.second);
}

export function collectShellIds(node: SplitNode): string[] {
	if (node.type === "pane") return [node.shellId];
	return [...collectShellIds(node.first), ...collectShellIds(node.second)];
}

function firstPaneId(node: SplitNode): string {
	return node.type === "pane" ? node.paneId : firstPaneId(node.first);
}

function hasPaneId(node: SplitNode, paneId: string): boolean {
	if (node.type === "pane") return node.paneId === paneId;
	return hasPaneId(node.first, paneId) || hasPaneId(node.second, paneId);
}

export function findPaneShellId(node: SplitNode, paneId: string): string | null {
	if (node.type === "pane") return node.paneId === paneId ? node.shellId : null;
	return findPaneShellId(node.first, paneId) ?? findPaneShellId(node.second, paneId);
}

function replacePane(node: SplitNode, targetPaneId: string, replacement: SplitNode): { node: SplitNode; changed: boolean } {
	if (node.type === "pane") {
		return node.paneId === targetPaneId ? { node: replacement, changed: true } : { node, changed: false };
	}
	const first = replacePane(node.first, targetPaneId, replacement);
	if (first.changed) return { node: { ...node, first: first.node }, changed: true };
	const second = replacePane(node.second, targetPaneId, replacement);
	if (second.changed) return { node: { ...node, second: second.node }, changed: true };
	return { node, changed: false };
}

function removePane(node: SplitNode, targetPaneId: string): SplitNode | null {
	if (node.type === "pane") return node.paneId === targetPaneId ? null : node;
	const first = removePane(node.first, targetPaneId);
	const second = removePane(node.second, targetPaneId);
	if (!first && !second) return null;
	if (!first) return second;
	if (!second) return first;
	return first === node.first && second === node.second ? node : { ...node, first, second };
}

function pruneNode(node: SplitNode, liveShellIds: ReadonlySet<string>): SplitNode | null {
	if (node.type === "pane") return liveShellIds.has(node.shellId) ? node : null;
	const first = pruneNode(node.first, liveShellIds);
	const second = pruneNode(node.second, liveShellIds);
	if (!first && !second) return null;
	if (!first) return second;
	if (!second) return first;
	return first === node.first && second === node.second ? node : { ...node, first, second };
}

function updateSplitRatio(node: SplitNode, splitId: string, ratio: number): SplitNode {
	if (node.type === "pane") return node;
	if (node.id === splitId) {
		const clamped = Math.max(0.15, Math.min(0.85, ratio));
		return { ...node, ratio: clamped };
	}
	const first = updateSplitRatio(node.first, splitId, ratio);
	const second = updateSplitRatio(node.second, splitId, ratio);
	return first === node.first && second === node.second ? node : { ...node, first, second };
}

interface Rect { paneId: string; x1: number; y1: number; x2: number; y2: number }

function layoutRects(node: SplitNode, x1 = 0, y1 = 0, x2 = 1, y2 = 1): Rect[] {
	if (node.type === "pane") return [{ paneId: node.paneId, x1, y1, x2, y2 }];
	if (node.direction === "right") {
		const mid = x1 + (x2 - x1) * node.ratio;
		return [...layoutRects(node.first, x1, y1, mid, y2), ...layoutRects(node.second, mid, y1, x2, y2)];
	}
	const mid = y1 + (y2 - y1) * node.ratio;
	return [...layoutRects(node.first, x1, y1, x2, mid), ...layoutRects(node.second, x1, mid, x2, y2)];
}

function neighborPane(root: SplitNode, activePaneId: string, direction: FocusDirection): string {
	const rects = layoutRects(root);
	const cur = rects.find((r) => r.paneId === activePaneId);
	if (!cur) return activePaneId;
	const cx = (cur.x1 + cur.x2) / 2;
	const cy = (cur.y1 + cur.y2) / 2;
	const eps = 1e-6;
	let best: { paneId: string; primary: number; secondary: number } | null = null;
	for (const r of rects) {
		if (r.paneId === activePaneId) continue;
		const rcx = (r.x1 + r.x2) / 2;
		const rcy = (r.y1 + r.y2) / 2;
		let primary = -1;
		let secondary = 0;
		if (direction === "right" && r.x1 >= cur.x2 - eps) {
			primary = r.x1 - cur.x2;
			secondary = Math.abs(rcy - cy);
		} else if (direction === "left" && r.x2 <= cur.x1 + eps) {
			primary = cur.x1 - r.x2;
			secondary = Math.abs(rcy - cy);
		} else if (direction === "down" && r.y1 >= cur.y2 - eps) {
			primary = r.y1 - cur.y2;
			secondary = Math.abs(rcx - cx);
		} else if (direction === "up" && r.y2 <= cur.y1 + eps) {
			primary = cur.y1 - r.y2;
			secondary = Math.abs(rcx - cx);
		}
		if (primary < -eps) continue;
		if (!best || primary < best.primary - eps || (Math.abs(primary - best.primary) <= eps && secondary < best.secondary)) {
			best = { paneId: r.paneId, primary, secondary };
		}
	}
	return best ? best.paneId : activePaneId;
}

export function reduceTerminalLayout(state: TerminalLayoutState, action: TerminalLayoutAction): TerminalLayoutState {
	switch (action.type) {
		case "openTab": {
			const tab: TerminalTab = {
				id: action.tabId,
				title: `${action.titleBase} ${state.nextNumber}`,
				root: { type: "pane", paneId: action.paneId, shellId: action.shellId },
				activePaneId: action.paneId,
			};
			return {
				tabs: [...state.tabs, tab],
				activeTabId: tab.id,
				nextNumber: state.nextNumber + 1,
			};
		}
		case "selectTab": {
			if (!state.tabs.some((t) => t.id === action.tabId)) return state;
			return { ...state, activeTabId: action.tabId };
		}
		case "closeTab": {
			const idx = state.tabs.findIndex((t) => t.id === action.tabId);
			if (idx < 0) return state;
			const tabs = state.tabs.filter((t) => t.id !== action.tabId);
			const activeTabId = state.activeTabId === action.tabId
				? (tabs[Math.min(idx, tabs.length - 1)]?.id ?? null)
				: state.activeTabId;
			return { ...state, tabs, activeTabId };
		}
		case "focusPane": {
			const tabs = state.tabs.map((t) => t.id === action.tabId && hasPaneId(t.root, action.paneId)
				? { ...t, activePaneId: action.paneId }
				: t);
			return { ...state, tabs };
		}
		case "splitPane": {
			const target = state.tabs.find((t) => t.id === action.tabId);
			if (!target || countPanes(target.root) >= MAX_PANES_PER_TAB) return state;
			const existingShellId = findPaneShellId(target.root, action.paneId);
			if (!existingShellId) return state;
			const replacement: SplitNode = {
				type: "split",
				id: action.splitId,
				direction: action.direction,
				ratio: 0.5,
				first: { type: "pane", paneId: action.paneId, shellId: existingShellId },
				second: { type: "pane", paneId: action.newPaneId, shellId: action.newShellId },
			};
			const { node, changed } = replacePane(target.root, action.paneId, replacement);
			if (!changed) return state;
			return {
				...state,
				tabs: state.tabs.map((t) => t.id === action.tabId ? { ...t, root: node, activePaneId: action.newPaneId } : t),
			};
		}
		case "closePane": {
			const idx = state.tabs.findIndex((t) => t.id === action.tabId);
			if (idx < 0) return state;
			const target = state.tabs[idx]!;
			const nextRoot = removePane(target.root, action.paneId);
			if (!nextRoot) {
				const tabs = state.tabs.filter((t) => t.id !== action.tabId);
				const activeTabId = state.activeTabId === action.tabId
					? (tabs[Math.min(idx, tabs.length - 1)]?.id ?? null)
					: state.activeTabId;
				return { ...state, tabs, activeTabId };
			}
			const activePaneId = hasPaneId(nextRoot, target.activePaneId) ? target.activePaneId : firstPaneId(nextRoot);
			return {
				...state,
				tabs: state.tabs.map((t) => t.id === action.tabId ? { ...t, root: nextRoot, activePaneId } : t),
			};
		}
		case "moveFocus": {
			const target = state.tabs.find((t) => t.id === action.tabId);
			if (!target) return state;
			const nextPaneId = neighborPane(target.root, target.activePaneId, action.direction);
			if (nextPaneId === target.activePaneId) return state;
			return {
				...state,
				tabs: state.tabs.map((t) => t.id === action.tabId ? { ...t, activePaneId: nextPaneId } : t),
			};
		}
		case "setRatio": {
			return {
				...state,
				tabs: state.tabs.map((t) => t.id === action.tabId
					? { ...t, root: updateSplitRatio(t.root, action.splitId, action.ratio) }
					: t),
			};
		}
		case "pruneDeadShells": {
			const tabs: TerminalTab[] = [];
			for (const tab of state.tabs) {
				const nextRoot = pruneNode(tab.root, action.liveShellIds);
				if (!nextRoot) continue;
				const activePaneId = hasPaneId(nextRoot, tab.activePaneId) ? tab.activePaneId : firstPaneId(nextRoot);
				tabs.push({ ...tab, root: nextRoot, activePaneId });
			}
			const activeTabId = tabs.some((t) => t.id === state.activeTabId) ? state.activeTabId : (tabs[0]?.id ?? null);
			return { ...state, tabs, activeTabId };
		}
		case "restore":
			return action.state;
	}
}

export function mapTerminalShortcut(event: {
	ctrlKey: boolean;
	shiftKey: boolean;
	metaKey?: boolean;
	altKey?: boolean;
	key: string;
	code?: string;
}, hasSelection = false): TerminalShortcutAction | null {
	// Like Windows Terminal and VS Code: Ctrl+C copies a selection and interrupts only when nothing is selected.
	if (hasSelection && event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey && event.key.toUpperCase() === "C") return "copy";
	if (!event.ctrlKey || !event.shiftKey || event.altKey || event.metaKey) return null;
	if (event.code === "Digit5" || event.key === "5" || event.key === "%") return "split-right";
	if (event.code === "Quote" || event.key === '"') return "split-down";
	if (event.key === "ArrowLeft") return "focus-left";
	if (event.key === "ArrowRight") return "focus-right";
	if (event.key === "ArrowUp") return "focus-up";
	if (event.key === "ArrowDown") return "focus-down";
	const upper = event.key.toUpperCase();
	if (upper === "W") return "close-pane";
	if (upper === "C") return "copy";
	if (upper === "V") return "paste";
	return null;
}

/** Right-click copies the selection when there is one, otherwise pastes. */
export function pointerAction(hasSelection: boolean): "copy" | "paste" {
	return hasSelection ? "copy" : "paste";
}

export function extractLastLines(lines: readonly string[], maxLines = 60): string {
	let end = lines.length;
	while (end > 0 && lines[end - 1]!.trim() === "") end--;
	if (end === 0) return "";
	const start = Math.max(0, end - maxLines);
	return lines
		.slice(start, end)
		.map((line) => (line.length > 0 ? `> ${line}` : ">"))
		.join("\n");
}

const LAYOUT_PREFIX = "ab.pty.layout.";

export function loadSavedLayout(folder: string): TerminalLayoutState {
	try {
		const raw = localStorage.getItem(LAYOUT_PREFIX + folder);
		if (!raw) return initialTerminalLayout();
		const parsed = JSON.parse(raw) as Partial<TerminalLayoutState>;
		if (!Array.isArray(parsed.tabs)) return initialTerminalLayout();
		return {
			tabs: parsed.tabs,
			activeTabId: typeof parsed.activeTabId === "string" ? parsed.activeTabId : (parsed.tabs[0]?.id ?? null),
			nextNumber: typeof parsed.nextNumber === "number" && parsed.nextNumber >= 1 ? parsed.nextNumber : parsed.tabs.length + 1,
		};
	} catch {
		return initialTerminalLayout();
	}
}

export function saveLayout(folder: string, state: TerminalLayoutState): void {
	try {
		localStorage.setItem(LAYOUT_PREFIX + folder, JSON.stringify(state));
	} catch { /* Storage may be disabled. */ }
}

/** What "Send to agent" quotes: the selected text if there is any, otherwise the last 60 lines. */
export function terminalQuote(selection: string, lines: readonly string[]): string {
	if (selection.trim()) return extractLastLines(selection.replace(/\r\n/g, "\n").split("\n"), Number.MAX_SAFE_INTEGER);
	return extractLastLines(lines, 60);
}
