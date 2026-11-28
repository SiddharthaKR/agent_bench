import { useEffect, useMemo, useRef, useState } from "react";
import { listen } from "../api.ts";
import type { FeedItem } from "./reduce.ts";
import { parseProblems } from "./problems.ts";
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
	folder: string;
	height: number;
	open: boolean;
	tab: BottomTab;
	items: FeedItem[];
	stream: string;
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
	const closeStream = useRef<(() => void) | null>(null);
	const outRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		return () => { closeStream.current?.(); };
	}, []);

	useEffect(() => {
		if (outRef.current) outRef.current.scrollTop = outRef.current.scrollHeight;
	}, [lines]);

	const runCommand = async () => {
		const cmd = command.trim();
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
			setRunningId(null);
			props.onError(error);
		}
	};

	const problems = useMemo(() => {
		const rows = [];
		for (const item of props.items) {
			if (item.type === "step" && ["compile", "lint", "run_sim"].includes(item.tool) && item.result) {
				rows.push(...parseProblems(item.result, item.tool));
			}
		}
		const termText = lines.filter((l) => l.stream !== "info").map((l) => l.text).join("\n");
		if (termText) rows.push(...parseProblems(termText, "terminal"));
		return rows;
	}, [props.items, lines]);

	const errors = problems.filter((p) => p.severity === "error").length;
	const warnings = problems.filter((p) => p.severity === "warning").length;

	return <section className="work-bottom" style={props.open ? { height: props.height + "px" } : undefined} aria-label="Bottom panel">
		<div className="work-bottom-tabs">
			{(["Terminal", "Problems", "Output"] as const).map((name) => {
				const active = props.open && props.tab === name;
				return <button key={name} type="button" className="btn btn-ghost work-bottom-tab" aria-pressed={active} onClick={() => props.onSelectTab(name)}>
					<span>{name}</span>
					{name === "Problems" && (errors > 0 || warnings > 0) && (
						<span className={`pill ${errors > 0 ? "bad" : "warn"}`}>{errors}E · {warnings}W</span>
					)}
				</button>;
			})}
		</div>
		{props.open && <div className="work-bottom-body">
			{props.tab === "Terminal" && <div className="work-terminal">
				<div className="work-terminal-output mono" ref={outRef}>
					{lines.length === 0 ? <div className="muted">Run a command in {props.folder}</div> : lines.map((line, i) => (
						<div key={i} className={line.stream === "stderr" ? "tone-bad" : line.stream === "info" ? "muted" : ""}>{line.text || " "}</div>
					))}
				</div>
				<form className="work-terminal-form" onSubmit={(event) => { event.preventDefault(); void runCommand(); }}>
					<input
						className="input mono"
						aria-label="Terminal command"
						placeholder="Run a command"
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
					{runningId && <button type="button" className="btn btn-danger" onClick={() => void stopTerminal(runningId).catch(props.onError)}>Stop</button>}
				</form>
			</div>}
			{props.tab === "Problems" && <div className="work-problems">
				{problems.length === 0 ? <p className="muted work-padding">No problems reported.</p> : problems.map((p, i) => (
					<button key={i} type="button" className="btn btn-ghost work-problem-row" onClick={() => props.onOpenFile(p.file, p.line)}>
						<span className={p.severity === "error" ? "tone-bad" : "tone-warn"}>{p.severity}</span>
						<span className="mono">{p.file}:{p.line}{p.column ? `:${p.column}` : ""}</span>
						<span className="work-problem-msg">{p.message}</span>
						<span className="small muted">{p.source}</span>
					</button>
				))}
			</div>}
			{props.tab === "Output" && <div className="work-bottom-output mono">
				{props.stream ? <pre className="work-block">{props.stream}</pre> : <p className="muted work-padding">No live output yet.</p>}
			</div>}
		</div>}
	</section>;
}
