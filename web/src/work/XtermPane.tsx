import { useEffect, useRef } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { listen } from "../api.ts";
import { ptyStreamUrl, resizePty, sendPtyInput, type PtyEvent } from "./pty.ts";
import { terminalQuote, mapTerminalShortcut, pointerAction, type TerminalShortcutAction } from "./pty-layout.ts";

/** Copies the selection to the clipboard and clears it, so the next Ctrl+C interrupts again. */
function copySelection(term: Terminal) {
	const text = term.getSelection();
	if (text) void navigator.clipboard?.writeText(text).catch(() => {});
	term.clearSelection();
}

/** Pastes through xterm so bracketed paste and line endings are handled; onData sends it to the shell. */
function pasteClipboard(term: Terminal) {
	void navigator.clipboard?.readText().then((text) => { if (text) term.paste(text); }).catch(() => {});
}

function readCssVar(name: string, fallback: string): string {
	const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
	return value || fallback;
}

function readXtermTheme() {
	return {
		background: readCssVar("--bg", "#0F1115"),
		foreground: readCssVar("--ink", "#D6DAE1"),
		cursor: readCssVar("--tintink", "#3794FF"),
		selectionBackground: readCssVar("--tint", "#04395E"),
		black: readCssVar("--bg", "#0F1115"),
		red: readCssVar("--bad", "#f08a5d"),
		green: "#0DBC79", // ANSI green stays green (the accent is blue now)
		yellow: readCssVar("--warn", "#edb55a"),
		blue: readCssVar("--ok", "#7cc7de"),
		magenta: readCssVar("--badink", "#f2a47e"),
		cyan: readCssVar("--ok", "#7cc7de"),
		white: readCssVar("--ink", "#D6DAE1"),
		brightBlack: readCssVar("--muted", "#8C93A1"),
		brightWhite: readCssVar("--ink2", "#c4c4c4"),
	};
}

export interface XtermPaneProps {
	paneId: string;
	shellId: string;
	active: boolean;
	visible: boolean;
	onFocus: () => void;
	onExit: (shellId: string) => void;
	onShortcut: (action: Exclude<TerminalShortcutAction, "copy" | "paste">) => void;
	registerSnapshot: (paneId: string, reader: (() => string) | null) => void;
}

export function XtermPane(props: XtermPaneProps) {
	const containerRef = useRef<HTMLDivElement>(null);
	const termRef = useRef<Terminal | null>(null);
	const fitRef = useRef<FitAddon | null>(null);
	const onFocusRef = useRef(props.onFocus);
	onFocusRef.current = props.onFocus;
	const onExitRef = useRef(props.onExit);
	onExitRef.current = props.onExit;
	const onShortcutRef = useRef(props.onShortcut);
	onShortcutRef.current = props.onShortcut;

	useEffect(() => {
		const container = containerRef.current;
		if (!container) return;

		const term = new Terminal({
			fontFamily: '"JetBrains Mono", monospace',
			fontSize: 13,
			cursorBlink: true,
			theme: readXtermTheme(),
		});
		const fitAddon = new FitAddon();
		term.loadAddon(fitAddon);
		term.open(container);
		termRef.current = term;
		fitRef.current = fitAddon;

		const syncSize = () => {
			if (container.clientWidth === 0 || container.clientHeight === 0) return;
			try {
				fitAddon.fit();
				if (term.cols >= 2 && term.rows >= 2) {
					void resizePty(props.shellId, term.cols, term.rows).catch(() => {});
				}
			} catch { /* container may be hidden */ }
		};
		const raf = requestAnimationFrame(syncSize);

		const resizeObserver = new ResizeObserver(() => {
			requestAnimationFrame(syncSize);
		});
		resizeObserver.observe(container);

		const themeObserver = new MutationObserver(() => {
			term.options.theme = readXtermTheme();
		});
		themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

		term.attachCustomKeyEventHandler((event) => {
			if (event.type !== "keydown") return true;
			const action = mapTerminalShortcut(event, term.hasSelection());
			if (!action) return true;
			if (action === "copy") {
				event.preventDefault();
				copySelection(term);
				return false;
			}
			if (action === "paste") {
				event.preventDefault();
				pasteClipboard(term);
				return false;
			}
			event.preventDefault();
			onShortcutRef.current(action);
			return false;
		});

		const dataSub = term.onData((data) => {
			void sendPtyInput(props.shellId, data).catch(() => {});
		});

		const stopStream = listen<PtyEvent>(ptyStreamUrl(props.shellId), (event) => {
			if (event.type === "data") {
				term.write(event.data);
			} else if (event.type === "open-folder") {
				window.dispatchEvent(new CustomEvent("agent-bench:open-folder", { detail: event.folder }));
			} else if (event.type === "exit") {
				term.writeln(`\r\n[Exited with code ${event.code ?? "null"}]`);
				onExitRef.current(props.shellId);
			}
		});

		props.registerSnapshot(props.paneId, () => {
			const buf = term.buffer.active;
			const lines: string[] = [];
			for (let i = 0; i < buf.length; i++) {
				const line = buf.getLine(i);
				if (line) lines.push(line.translateToString(true));
			}
			return terminalQuote(term.getSelection(), lines); // the selection if any, else the last 60 lines
		});

		return () => {
			cancelAnimationFrame(raf);
			props.registerSnapshot(props.paneId, null);
			stopStream();
			dataSub.dispose();
			resizeObserver.disconnect();
			themeObserver.disconnect();
			term.dispose();
			termRef.current = null;
			fitRef.current = null;
		};
	}, [props.paneId, props.shellId, props.registerSnapshot]);

	useEffect(() => {
		if (!props.visible) return;
		const raf = requestAnimationFrame(() => {
			const container = containerRef.current;
			if (!container || container.clientWidth === 0 || container.clientHeight === 0) return;
			try {
				fitRef.current?.fit();
				const term = termRef.current;
				if (term && term.cols >= 2 && term.rows >= 2) {
					void resizePty(props.shellId, term.cols, term.rows).catch(() => {});
				}
			} catch { /* ignore */ }
		});
		return () => cancelAnimationFrame(raf);
	}, [props.visible, props.shellId]);

	useEffect(() => {
		if (props.active && props.visible) termRef.current?.focus();
	}, [props.active, props.visible]);

	return <div
		className={`work-pty-pane ${props.active ? "work-pty-pane-active" : ""}`}
		onMouseDown={() => onFocusRef.current()}
		onContextMenu={(event) => {
			event.preventDefault();
			const term = termRef.current;
			if (!term) return;
			if (pointerAction(term.hasSelection()) === "copy") copySelection(term);
			else pasteClipboard(term);
		}}
	>
		<div className="work-pty-canvas" ref={containerRef} />
	</div>;
}
