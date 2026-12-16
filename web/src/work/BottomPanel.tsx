import { t } from "../i18n.ts";
import { useEffect, useMemo, useRef, useState } from "react";
import { PanelClose } from "./panel-visibility.tsx";
import { listen } from "../api.ts";
import type { FeedItem } from "./reduce.ts";
import { parseProblems, problemsFromTools } from "./problems.ts";
import { TerminalTabs } from "./TerminalTabs.tsx";
import {
	appendTerminalLines,
	historyStep,
	startTerminal,
	stopTerminal,
	terminalEventsUrl,
	type TerminalEvent,
	type TerminalLine,
} from "./terminal.ts";

export type BottomTab = "Terminal" | "Problems" | "Output";

interface BottomPanelProps {
	/** Hides the whole panel; the Work screen's "Show:" row brings it back. */
	onClose?: () => void;
	/** Grows the panel to nearly the full height, or back (like VS Code's maximize panel). */
	onMaximize?: () => void;
	maximized?: boolean;
	folder: string;
	height: number;
	open: boolean;
	tab: BottomTab;
	items: FeedItem[];
	output: Extract<FeedItem, { type: "step" }> | null;
	commandTools?: string[];
	externalRun?: { key: number; name: string; command: string } | null;
	onCommandEvent?: (name: string, event: TerminalEvent) => void;
	onSendToAgent: (quoted: string) => void;
	onSelectTab: (tab: BottomTab) => void;
	onOpenFile: (path: string, line: number) => void;
	onError: (error: unknown) => void;
}

export function BottomPanel(props: BottomPanelProps) {
	const [command, setCommand] = useState("");
	const [history, setHistory] = useState<string[]>([]);
	const [histIndex, setHistIndex] = useState(-1);
	const [draft, setDraft] = useState("");
	const [lines, setLines] = useState<TerminalLine[]>([]);
	const [runningId, setRunningId] = useState<string | null>(null);
	const [unavailableReason, setUnavailableReason] = useState<string | null>(null);
	const closeStream = useRef<(() => void) | null>(null);
	const outRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		return () => { closeStream.current?.(); };
	}, []);

	useEffect(() => {
		if (outRef.current) outRef.current.scrollTop = outRef.current.scrollHeight;
	}, [lines]);

	const lastExternalKey = useRef(0);
	const onErrorRef = useRef(props.onError);
	onErrorRef.current = props.onError;
	const onCommandEventRef = useRef(props.onCommandEvent);
	onCommandEventRef.current = props.onCommandEvent;

	const startCmd = async (cmd: string, cmdName?: string) => {
		if (!cmd || runningId) return;
		setHistory((prev) => prev[prev.length - 1] === cmd ? prev : [...prev, cmd]);
		setHistIndex(-1);
		setDraft("");
		setCommand("");
		setLines((prev) => appendTerminalLines(prev, "info", `$ ${cmd}`));
		try {
			const { id } = await startTerminal(props.folder, cmd);
			setRunningId(id);
			closeStream.current?.();
			closeStream.current = listen<TerminalEvent>(terminalEventsUrl(id), (event) => {
				if (cmdName) onCommandEventRef.current?.(cmdName, event);
				if (event.type === "data") {
					setLines((prev) => appendTerminalLines(prev, event.stream, event.text));
				} else if (event.type === "exit") {
					setLines((prev) => appendTerminalLines(prev, event.code === 0 ? "info" : "stderr", `Exited with code ${event.code ?? "null"}`));
					setRunningId(null);
					closeStream.current?.();
					closeStream.current = null;
				}
			});
		} catch (error) {
			if (cmdName) onCommandEventRef.current?.(cmdName, { type: "exit", code: 1 });
			setRunningId(null);
			onErrorRef.current(error);
		}
	};

	const runCommand = () => startCmd(command.trim());

	useEffect(() => {
		const ext = props.externalRun;
		if (!ext || ext.key === lastExternalKey.current) return;
		lastExternalKey.current = ext.key;
		void startCmd(ext.command, ext.name);
	});

	const problems = useMemo(() => {
		const rows = problemsFromTools(props.items, props.commandTools);
		const termText = lines.filter((l) => l.stream !== "info").map((l) => l.text).join("\n");
		if (termText) rows.push(...parseProblems(termText, "terminal"));
		return rows;
	}, [props.items, props.commandTools, lines]);

	const errors = problems.filter((p) => p.severity === "error").length;
	const warnings = problems.filter((p) => p.severity === "warning").length;

	return <section className="work-bottom" data-contextual-target="network-terminal" style={props.open ? { height: props.height + "px" } : undefined} aria-label={t("Bottom panel")}>
		<div className="work-bottom-tabs">
			{(["Terminal", "Problems", "Output"] as const).map((name) => {
				const active = props.open && props.tab === name;
				return <button key={name} type="button" className="btn btn-ghost work-bottom-tab" aria-pressed={active} onClick={() => props.onSelectTab(name)}>
					<span>{t(name)}</span>
					{name === "Problems" && (errors > 0 || warnings > 0) && (
						<span className={`pill ${errors > 0 ? "bad" : "warn"}`}>{errors}E · {warnings}W</span>
					)}
				</button>;
			})}
			<span className="work-bottom-spacer" />
			{props.onMaximize && <button type="button" className="btn btn-ghost small panel-close" aria-label={props.maximized ? "Restore panel size" : "Maximize panel"} title={props.maximized ? "Restore panel size" : "Maximize panel"} onClick={props.onMaximize}>{props.maximized ? "⌄" : "⌃"}</button>}
			{props.onClose && <PanelClose panel="terminal" onClose={props.onClose} />}
		</div>
		<div className="work-bottom-body" style={{ display: props.open ? "flex" : "none" }}>
			{unavailableReason === null ? (
				<TerminalTabs
					folder={props.folder}
					visible={props.open && props.tab === "Terminal"}
					onSendToAgent={props.onSendToAgent}
					onUnavailable={(reason) => setUnavailableReason(reason)}
					onError={props.onError}
				/>
			) : props.tab === "Terminal" && <div className="work-terminal">
				<div className="small muted work-pty-fallback-note">{unavailableReason}</div>
				<div className="work-terminal-output mono" ref={outRef}>
					{lines.length === 0 ? <div className="muted">{t("Run a command in")} {props.folder}</div> : lines.map((line, i) => (
						<div key={i} className={line.stream === "stderr" ? "tone-bad" : line.stream === "info" ? "muted" : ""}>{line.text || " "}</div>
					))}
				</div>
				<form className="work-terminal-form" onSubmit={(event) => { event.preventDefault(); void runCommand(); }}>
					<input
						className="input mono"
						aria-label="Terminal command"
						placeholder={t("Run a command")}
						value={command}
						onChange={(event) => { setCommand(event.target.value); setHistIndex(-1); }}
						onKeyDown={(event) => {
							if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
							event.preventDefault();
							const next = historyStep(history, histIndex, draft, command, event.key === "ArrowUp" ? "up" : "down");
							setHistIndex(next.index);
							setDraft(next.draft);
							setCommand(next.value);
						}}
					/>
					{runningId && <button type="button" className="btn btn-danger" onClick={() => void stopTerminal(runningId).catch(props.onError)}>{t("Stop")}</button>}
				</form>
			</div>}
			{props.open && props.tab === "Problems" && <div className="work-problems">
				{problems.length === 0 ? <p className="muted work-padding">{t("No recognized diagnostics in command output.")}</p> : problems.map((p, i) => (
					<button key={i} type="button" className="btn btn-ghost work-problem-row" disabled={!p.file} onClick={() => { if (p.file) props.onOpenFile(p.file, p.line || 1); }}>
						<span className={p.severity === "error" ? "tone-bad" : "tone-warn"}>{p.severity}</span>
						<span className="mono">{p.file ? `${p.file}:${p.line}${p.column ? `:${p.column}` : ""}` : "—"}</span>
						<span className="work-problem-msg">{p.message}</span>
						<span className="small muted">{p.source}</span>
					</button>
				))}
			</div>}
			{props.open && props.tab === "Output" && <div className="work-bottom-output mono">
				{props.output ? <>
					<p className="small muted work-output-label">{[props.output.tool, props.output.target].filter(Boolean).join(" · ")}</p>
					<pre className="work-block">{props.output.result}</pre>
				</> : <p className="muted work-padding">{t("No agent command output yet.")}</p>}
			</div>}
		</div>
	</section>;
}
