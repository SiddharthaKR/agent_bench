import { t } from "../i18n.ts";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { createPty, killPty, listPtys, PtyUnavailableError } from "./pty.ts";
import {
	collectShellIds,
	countPanes,
	findPaneShellId,
	initialTerminalLayout,
	loadSavedLayout,
	reduceTerminalLayout,
	saveLayout,
	type SplitDirection,
	type SplitNode,
	type TerminalShortcutAction,
} from "./pty-layout.ts";
import { XtermPane } from "./XtermPane.tsx";

interface TerminalTabsProps {
	folder: string;
	visible: boolean;
	onSendToAgent: (quoted: string) => void;
	onUnavailable: (reason: string) => void;
	onError: (error: unknown) => void;
}

function SplitSeparator({
	direction,
	ratio,
	onResize,
}: {
	direction: SplitDirection;
	ratio: number;
	onResize: (nextRatio: number) => void;
}) {
	const horizontal = direction === "down";
	const dragRef = useRef<{ startPos: number; startRatio: number; totalSize: number } | null>(null);
	return <div
		className={`work-separator ${horizontal ? "work-separator-horizontal" : ""}`}
		role="separator"
		tabIndex={0}
		aria-orientation={horizontal ? "horizontal" : "vertical"}
		aria-label={horizontal ? "Split height" : "Split width"}
		onPointerDown={(event) => {
			if (!event.isPrimary || event.button !== 0) return;
			const parent = event.currentTarget.parentElement;
			if (!parent) return;
			const totalSize = horizontal ? parent.clientHeight : parent.clientWidth;
			if (totalSize <= 0) return;
			event.currentTarget.setPointerCapture(event.pointerId);
			dragRef.current = {
				startPos: horizontal ? event.clientY : event.clientX,
				startRatio: ratio,
				totalSize,
			};
		}}
		onPointerMove={(event) => {
			const drag = dragRef.current;
			if (!drag || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
			const pos = horizontal ? event.clientY : event.clientX;
			onResize(drag.startRatio + (pos - drag.startPos) / drag.totalSize);
		}}
		onLostPointerCapture={() => { dragRef.current = null; }}
		onDoubleClick={() => onResize(0.5)}
	/>;
}

export function TerminalTabs(props: TerminalTabsProps) {
	const [layout, dispatch] = useReducer(reduceTerminalLayout, undefined, initialTerminalLayout);
	const [liveShells, setLiveShells] = useState<Map<string, boolean>>(() => new Map());
	const [busy, setBusy] = useState(false);
	const snapshots = useRef(new Map<string, () => string>());
	const initializedFolder = useRef<string | null>(null);
	const onUnavailableRef = useRef(props.onUnavailable);
	onUnavailableRef.current = props.onUnavailable;
	const onErrorRef = useRef(props.onError);
	onErrorRef.current = props.onError;

	const registerSnapshot = useCallback((paneId: string, reader: (() => string) | null) => {
		if (reader) snapshots.current.set(paneId, reader);
		else snapshots.current.delete(paneId);
	}, []);

	// The folder whose automatic shell failed. Without this, a failure (a folder that no longer exists, no
	// shell) cleared `busy`, which re-ran the auto-open effect: it retried many times a second and filled
	// the chat with the same error. After one failure the user opens a shell with + instead.
	const autoOpenFailed = useRef<string | null>(null);

	const openNewShell = useCallback(async (mode: { kind: "tab" } | { kind: "split"; tabId: string; paneId: string; direction: SplitDirection }, auto = false) => {
		setBusy(true);
		try {
			const { id } = await createPty(props.folder, 80, 24);
			const list = await listPtys().catch(() => []);
			const info = list.find((s) => s.id === id);
			setLiveShells((prev) => {
				const next = new Map(prev);
				next.set(id, true);
				return next;
			});
			if (mode.kind === "tab") {
				dispatch({
					type: "openTab",
					tabId: crypto.randomUUID(),
					paneId: crypto.randomUUID(),
					shellId: id,
					titleBase: info?.title ?? "shell",
				});
			} else {
				dispatch({
					type: "splitPane",
					tabId: mode.tabId,
					paneId: mode.paneId,
					direction: mode.direction,
					newPaneId: crypto.randomUUID(),
					newShellId: id,
					splitId: crypto.randomUUID(),
				});
			}
		} catch (error) {
			if (auto) autoOpenFailed.current = props.folder;
			if (error instanceof PtyUnavailableError) onUnavailableRef.current(error.message);
			else onErrorRef.current(error);
		} finally {
			setBusy(false);
		}
	}, [props.folder]);

	useEffect(() => {
		if (initializedFolder.current === props.folder) return;
		initializedFolder.current = props.folder;
		let cancelled = false;
		const saved = loadSavedLayout(props.folder);
		void listPtys().then((list) => {
			if (cancelled) return;
			const liveMap = new Map<string, boolean>();
			const existingIds = new Set<string>();
			for (const item of list) {
				liveMap.set(item.id, item.alive);
				existingIds.add(item.id);
			}
			setLiveShells(liveMap);

			const pruned = reduceTerminalLayout(saved, { type: "pruneDeadShells", liveShellIds: existingIds });
			dispatch({ type: "restore", state: pruned });
		}).catch(() => {});
		return () => { cancelled = true; };
	// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [props.folder]);

	useEffect(() => {
		saveLayout(props.folder, layout);
	}, [props.folder, layout]);

	useEffect(() => {
		if (!props.visible || layout.tabs.length > 0 || busy || autoOpenFailed.current === props.folder) return;
		let cancelled = false;
		const saved = loadSavedLayout(props.folder);
		void listPtys().then((list) => {
			if (cancelled) return;
			const existingIds = new Set(list.map((s) => s.id));
			const pruned = reduceTerminalLayout(saved, { type: "pruneDeadShells", liveShellIds: existingIds });
			if (pruned.tabs.length === 0) {
				void openNewShell({ kind: "tab" }, true);
			}
		}).catch(() => {
			if (!cancelled) void openNewShell({ kind: "tab" }, true);
		});
		return () => { cancelled = true; };
	}, [props.visible, layout.tabs.length, busy, props.folder, openNewShell]);

	const activeTab = layout.tabs.find((t) => t.id === layout.activeTabId) ?? null;
	const activePaneCount = activeTab ? countPanes(activeTab.root) : 0;

	const handleCloseTab = (tabId: string) => {
		const tab = layout.tabs.find((t) => t.id === tabId);
		if (!tab) return;
		const shellIds = collectShellIds(tab.root);
		const anyAlive = shellIds.some((id) => liveShells.get(id) !== false);
		if (anyAlive && !window.confirm(`Close "${tab.title}" and stop its running shell?`)) return;
		for (const id of shellIds) void killPty(id).catch(() => {});
		dispatch({ type: "closeTab", tabId });
	};

	const handleClosePane = (tabId: string, paneId: string) => {
		const tab = layout.tabs.find((t) => t.id === tabId);
		if (!tab) return;
		const shellId = findPaneShellId(tab.root, paneId);
		if (shellId && liveShells.get(shellId) !== false) {
			if (!window.confirm("Close this terminal pane and stop its running shell?")) return;
		}
		if (shellId) void killPty(shellId).catch(() => {});
		dispatch({ type: "closePane", tabId, paneId });
	};

	const handleShortcut = (tabId: string, action: Exclude<TerminalShortcutAction, "copy" | "paste">) => {
		const tab = layout.tabs.find((t) => t.id === tabId);
		if (!tab) return;
		if (action === "split-right") {
			if (!busy) void openNewShell({ kind: "split", tabId, paneId: tab.activePaneId, direction: "right" });
		} else if (action === "split-down") {
			if (!busy) void openNewShell({ kind: "split", tabId, paneId: tab.activePaneId, direction: "down" });
		} else if (action === "close-pane") {
			handleClosePane(tabId, tab.activePaneId);
		} else if (action === "focus-left") {
			dispatch({ type: "moveFocus", tabId, direction: "left" });
		} else if (action === "focus-right") {
			dispatch({ type: "moveFocus", tabId, direction: "right" });
		} else if (action === "focus-up") {
			dispatch({ type: "moveFocus", tabId, direction: "up" });
		} else if (action === "focus-down") {
			dispatch({ type: "moveFocus", tabId, direction: "down" });
		}
	};

	const handleSendToAgent = () => {
		if (!activeTab) return;
		const reader = snapshots.current.get(activeTab.activePaneId);
		const quoted = reader?.() ?? "";
		if (quoted) props.onSendToAgent(quoted);
	};

	const handleExit = useCallback((shellId: string) => {
		setLiveShells((prev) => {
			const next = new Map(prev);
			next.set(shellId, false);
			return next;
		});
	}, []);

	function renderNode(tabId: string, activePaneId: string, node: SplitNode): React.ReactNode {
		if (node.type === "pane") {
			return <XtermPane
				key={node.paneId}
				paneId={node.paneId}
				shellId={node.shellId}
				active={node.paneId === activePaneId}
				visible={props.visible}
				onFocus={() => dispatch({ type: "focusPane", tabId, paneId: node.paneId })}
				onExit={handleExit}
				onShortcut={(action) => handleShortcut(tabId, action)}
				registerSnapshot={registerSnapshot}
			/>;
		}
		return <div key={node.id} className={`work-pty-split work-pty-split-${node.direction}`}>
			<div className="work-pty-branch" style={{ flex: `${node.ratio} 1 0` }}>
				{renderNode(tabId, activePaneId, node.first)}
			</div>
			<SplitSeparator
				direction={node.direction}
				ratio={node.ratio}
				onResize={(ratio) => dispatch({ type: "setRatio", tabId, splitId: node.id, ratio })}
			/>
			<div className="work-pty-branch" style={{ flex: `${1 - node.ratio} 1 0` }}>
				{renderNode(tabId, activePaneId, node.second)}
			</div>
		</div>;
	}

	return <div className="work-pty-root" style={{ display: props.visible ? "flex" : "none" }}>
		<div className="work-pty-bar">
			<div className="work-pty-tabs" role="tablist" aria-label={t("Terminal tabs")}>
				{layout.tabs.map((tab) => {
					const active = tab.id === layout.activeTabId;
					return <div key={tab.id} className={`work-tab ${active ? "work-tab-active" : ""}`}>
						<button
							type="button"
							role="tab"
							aria-selected={active}
							className="btn btn-ghost work-tab-btn"
							onClick={() => dispatch({ type: "selectTab", tabId: tab.id })}
						>
							{tab.title}
						</button>
						<button
							type="button"
							className="btn btn-ghost work-tab-close"
							aria-label={`Close ${tab.title}`}
							onClick={() => handleCloseTab(tab.id)}
						>
							✕
						</button>
					</div>;
				})}
				<button
					type="button"
					className="btn btn-ghost work-pty-action"
					aria-label={t("New terminal")}
					title={t("New terminal")}
					disabled={busy}
					onClick={() => void openNewShell({ kind: "tab" })}
				>
					+
				</button>
			</div>
			{activeTab && <div className="work-pty-actions">
				<button
					type="button"
					className="btn btn-ghost work-pty-action"
					disabled={busy || activePaneCount >= 4}
					title="Split right (Ctrl+Shift+5)"
					onClick={() => void openNewShell({ kind: "split", tabId: activeTab.id, paneId: activeTab.activePaneId, direction: "right" })}
				>
					{t("Split right")}
				</button>
				<button
					type="button"
					className="btn btn-ghost work-pty-action"
					disabled={busy || activePaneCount >= 4}
					title="Split down (Ctrl+Shift+&quot;)"
					onClick={() => void openNewShell({ kind: "split", tabId: activeTab.id, paneId: activeTab.activePaneId, direction: "down" })}
				>
					{t("Split down")}
				</button>
				<button
					type="button"
					className="btn btn-ghost work-pty-action"
					title={t("Copy last 60 lines into the chat box")}
					onClick={handleSendToAgent}
				>
					{t("Send to agent")}
				</button>
				<button
					type="button"
					className="btn btn-ghost work-pty-action"
					title="Close pane (Ctrl+Shift+W)"
					onClick={() => handleClosePane(activeTab.id, activeTab.activePaneId)}
				>
					{t("Close pane")}
				</button>
			</div>}
		</div>
		<div className="work-pty-stage">
			{layout.tabs.map((tab) => (
				<div
					key={tab.id}
					className="work-pty-tab-body"
					style={{ display: tab.id === layout.activeTabId ? "flex" : "none" }}
				>
					{renderNode(tab.id, tab.activePaneId, tab.root)}
				</div>
			))}
		</div>
	</div>;
}
