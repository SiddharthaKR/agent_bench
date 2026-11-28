import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import type { ScreenProps } from "../App.tsx";
import type { SessionEvent, TreeNode } from "../../../src/shared/api.ts";
import { api, listen, sessionEventsUrl } from "../api.ts";
import { Editor } from "./Editor.tsx";
import { Feed } from "./Feed.tsx";
import { initialState, reduce } from "./reduce.ts";
import { useFile } from "./useFile.ts";
import { initialFigures, readFigures, recordFigure } from "./figures.ts";
import { Separator, usePanel } from "./Separator.tsx";
import { rememberedSession } from "./preferences.ts";
import { lastSession, sessionRequest, type SessionInfo } from "./sessions.ts";
import "./work.css";

type Tab = "File" | "Change" | "Output";
function hasPath(nodes: TreeNode[], path: string): boolean {
	return nodes.some((node) => node.path === path || (node.children && hasPath(node.children, path)));
}

function Tree({ nodes, depth = 0, selected, modified, open }: {
	nodes: TreeNode[]; depth?: number; selected?: string; modified: string[]; open: (path: string) => void;
}) {
	const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
	return <>{nodes.map((node) => {
		const directory = node.children !== undefined;
		const expanded = !(collapsed[node.path] ?? depth > 0);
		return <div key={node.path}>
			<button type="button" className="btn btn-ghost work-tree-row" style={{ paddingLeft: depth * 16 }}
				aria-expanded={directory ? expanded : undefined} aria-current={!directory && selected === node.path ? "true" : undefined}
				title={node.path} onClick={() => directory ? setCollapsed({ ...collapsed, [node.path]: expanded }) : open(node.path)}>
				<span aria-hidden="true">{directory ? expanded ? "▾" : "▸" : ""}</span><span className="work-tree-name">{node.name}</span>
				{modified.includes(node.path) && <strong className="tone-warn" aria-label="Agent changed this file">M</strong>}
			</button>
			{directory && expanded && <Tree nodes={node.children ?? []} depth={depth + 1} selected={selected} modified={modified} open={open} />}
		</div>;
	})}</>;
}

export function WorkScreen(props: ScreenProps & { onTraceFolder?: (folder: string) => void }) {
	const treePanel = usePanel("tree");
	const chatPanel = usePanel("chat");
	const [choices, setChoices] = useState<SessionInfo[]>([]);
	const [active, setActive] = useState<SessionInfo | null>(null);
	const [opening, setOpening] = useState(false);
	const [state, dispatch] = useReducer(reduce, undefined, initialState);
	const [metrics, setMetrics] = useState(initialFigures);
	const [now, setNow] = useState(() => performance.now());
	const onTraceFolder = props.onTraceFolder;
	useEffect(() => {
		if (state.status !== "working" && state.status !== "waiting") return;
		const timer = window.setInterval(() => setNow(performance.now()), 250);
		return () => window.clearInterval(timer);
	}, [state.status]);
	const figures = readFigures(metrics, now);
	const server = props.config.servers.find((candidate) => candidate.id === (active?.server ?? props.server));
	const limit = server && "contextTokens" in server && typeof server.contextTokens === "number" ? server.contextTokens : null;
	const cells = [
		["Speed", figures.speed === null || state.status !== "working" ? "—" : `${figures.speed.toFixed(1)} ~tok/s`],
		["First token", figures.first === null ? "—" : `${figures.first.toFixed(2)} s`],
		["Context", figures.context === null ? "—" : `${figures.context.toLocaleString()}${limit ? " / " + limit.toLocaleString() : ""}`],
		["Step and time", figures.elapsed === null ? "—" : `${figures.steps} · ${Math.floor(figures.elapsed)} s`],
	];
	const [tab, setTab] = useState<Tab>("File");
	const [folderInput, setFolderInput] = useState(props.folder);
	const [tree, setTree] = useState<TreeNode[]>([]);
	const treeRef = useRef(tree);
	treeRef.current = tree;
	const [treeError, setTreeError] = useState("");
	const [loadingTree, setLoadingTree] = useState(false);
	const [askFirst, setAskFirst] = useState(true);
	const askRef = useRef(askFirst);
	askRef.current = askFirst;
	const [message, setMessage] = useState("");
	const [sending, setSending] = useState(false);
	const [resolving, setResolving] = useState(false);
	const session = useRef<string | null>(null);
	const creating = useRef<Promise<string | null> | null>(null);
	const close = useRef<(() => void) | null>(null);
	const generation = useRef(0);
	const treeRequest = useRef(0);
	const feed = useRef<HTMLDivElement>(null);
	const root = useRef<HTMLDivElement>(null);
	const pinned = useRef(true);
	const report = useCallback((error: unknown) => {
		dispatch({ type: "note", id: `local-${crypto.randomUUID()}`, text: error instanceof Error ? error.message : String(error), tone: "bad" });
	}, []);
	const file = useFile(props.folder, report);
	const fileRef = useRef(file);
	fileRef.current = file;
	const reset = useCallback(() => {
		++generation.current;
		setActive(null);
		setOpening(false);
		close.current?.();
		close.current = null;
		session.current = null;
		creating.current = null;
		setSending(false);
		setResolving(false);
		setMessage("");
		setTab("File");
		setMetrics(initialFigures());
		onTraceFolder?.("");
		pinned.current = true;
		dispatch({ type: "reset" });
	}, [onTraceFolder]);
	const loadTree = useCallback(async () => {
		const version = ++treeRequest.current;
		setLoadingTree(true);
		try {
			const nodes = await api.tree(props.folder);
			if (version === treeRequest.current) { setTree(nodes); setTreeError(""); }
		} catch (error) {
			if (version === treeRequest.current) { setTreeError(error instanceof Error ? error.message : String(error)); report(error); }
		} finally { if (version === treeRequest.current) setLoadingTree(false); }
	}, [props.folder, report]);

	useEffect(() => {
		setFolderInput(props.folder);
		setTree([]);
		void loadTree();
		return () => { ++treeRequest.current; };
	}, [props.folder, loadTree]);
	useEffect(() => {
		const container = root.current?.parentElement;
		if (!container) return;
		const observer = new MutationObserver(() => {
			if (container.hidden) void fileRef.current.save().catch(report);
		});
		observer.observe(container, { attributes: true, attributeFilter: ["hidden"] });
		return () => observer.disconnect();
	}, [report]);
	useEffect(() => {
		const saveShortcut = (event: KeyboardEvent) => {
			if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s" && !root.current?.closest("[hidden]")) {
				event.preventDefault();
				event.stopPropagation();
				void fileRef.current.save().catch(report);
			}
		};
		window.addEventListener("keydown", saveShortcut, true);
		return () => window.removeEventListener("keydown", saveShortcut, true);
	}, [report]);
	useLayoutEffect(() => {
		if (pinned.current && feed.current) feed.current.scrollTop = feed.current.scrollHeight;
	}, [state.items, state.stream, state.status]);
	const receive = useCallback((event: SessionEvent) => {
		dispatch(event);
		const time = performance.now();
		setMetrics((previous) => recordFigure(previous, event, time));
		if (event.type === "proposal" && event.state === "pending") setTab("File");
		if (event.type === "file") {
			void fileRef.current.changed(event.path);
			if (!hasPath(treeRef.current, event.path)) void loadTree();
		}
	}, [loadTree]);
	const list = useCallback(async () => {
		const version = generation.current;
		const rows = await sessionRequest<SessionInfo[]>("?" + new URLSearchParams({ folder: props.folder }));
		if (version === generation.current) setChoices(rows);
		return rows;
	}, [props.folder]);
	const select = useCallback(async (id: string) => {
		reset();
		const version = generation.current;
		if (!id) { lastSession(props.folder, ""); return; }
		setOpening(true);
		try {
			const info = await sessionRequest<SessionInfo>("/" + encodeURIComponent(id));
			if (version !== generation.current) return;
			session.current = id;
			setActive(info);
			setAskFirst(info.askFirst);
			lastSession(props.folder, id);
			close.current = listen<SessionEvent>(sessionEventsUrl(id), (event) => { if (version === generation.current) receive(event); });
		} catch (error) { if (version === generation.current) report(error); }
		finally { if (version === generation.current) setOpening(false); }
	}, [props.folder, receive, reset, report]);
	const previous = useRef({ folder: "", agent: "", server: "" });
	useEffect(() => {
		const changedSettings = previous.current.folder === props.folder &&
			(previous.current.agent !== props.agent || previous.current.server !== props.server);
		previous.current = { folder: props.folder, agent: props.agent, server: props.server };
		reset();
		setChoices([]);
		const version = generation.current;
		const remembered = changedSettings ? lastSession(props.folder, "") : lastSession(props.folder);
		setOpening(true);
		void list().then((rows) => {
			if (version !== generation.current) return;
			const id = rememberedSession(rows, remembered);
			if (id) void select(id);
			else setOpening(false);
		}).catch((error) => { if (version === generation.current) { setOpening(false); report(error); } });
		return () => { ++generation.current; close.current?.(); };
	}, [props.agent, props.server, props.folder, list, reset, select, report]);
	const manage = async (action: string) => {
		const id = session.current;
		const version = generation.current;
		if (action === "new") { await select(""); return; }
		if (action !== "rename" && action !== "delete") { await select(action); return; }
		if (!id || !active) return;
		try {
			if (action === "rename") {
				const title = window.prompt("Session title", active.title)?.trim();
				if (!title) return;
				const updated = await sessionRequest<SessionInfo>("/" + id, "PUT", title);
				if (version === generation.current) setActive(updated);
			} else {
				if (!window.confirm(`Delete the session "${active.title}"? Its chat history is removed; project files are not touched.`)) return;
				await sessionRequest("/" + id, "DELETE");
				if (version === generation.current) await select("");
			}
			if (version === generation.current || !session.current) await list();
		} catch (error) { if (version === generation.current) report(error); }
	};
	const send = async (text: string) => {
		if (!text.trim() || opening) return;
		const version = generation.current;
		setSending(true);
		try {
			let id = session.current;
			if (!id) {
				if (!creating.current) creating.current = (async () => {
					const initialAsk = askRef.current;
					const result = await api.createSession({ agent: props.agent, folder: props.folder, server: props.server, askFirst: initialAsk });
					if (version !== generation.current) return null;
					session.current = result.id;
					lastSession(props.folder, result.id);
					if ("traceFolder" in result && typeof result.traceFolder === "string") onTraceFolder?.(result.traceFolder);
					close.current = listen<SessionEvent>(sessionEventsUrl(result.id), (event) => { if (version === generation.current) receive(event); });
					if (initialAsk !== askRef.current) await api.setAskFirst(result.id, askRef.current);
					return result.id;
				})();
				id = await creating.current;
			}
			if (!id || version !== generation.current) return;
			await api.sendMessage(id, text);
			if (version === generation.current) {
				setMessage((draft) => draft === text ? "" : draft);
				const rows = await list();
				if (version === generation.current) setActive(rows.find((row) => row.id === id) ?? null);
			}
		} catch (error) { if (version === generation.current) { creating.current = null; report(error); } }
		finally { if (version === generation.current) setSending(false); }
	};
	const proposal = state.items.filter((item) => item.type === "proposal").at(-1);
	const output = state.output;
	const resolve = async (accept: boolean) => {
		if (!session.current || !proposal) return;
		setResolving(true);
		try { await api.resolveProposal(session.current, proposal.id, accept); }
		catch (error) { report(error); }
		finally { setResolving(false); }
	};
	const dirty = file.document && file.document.text !== file.document.saved;
	return <div className="work-screen" ref={root}>
		<div className="work-panels">
			<section className="card work-files" style={{ "--panel-width": treePanel.width + "px" } as React.CSSProperties} aria-label="Project files">
				<form className="work-folder-form" onSubmit={(event) => {
					event.preventDefault();
					const next = folderInput.trim();
					if (!next) return;
					void file.flush().then(() => { props.setFolder(next); if (next === props.folder) void loadTree(); }).catch(report);
				}}><label className="field"><span className="label">Folder</span><input className="input" value={folderInput} onChange={(event) => setFolderInput(event.target.value)} /></label><button className="btn" type="submit">Open</button></form>
				<div className="work-tree">{treeError ? <p className="tone-bad">{treeError}</p> : loadingTree && !tree.length ? <p className="muted">Loading…</p> : !tree.length ? <p className="muted">This folder has no files yet.</p> : <Tree nodes={tree} selected={file.document?.path} modified={state.files} open={(path) => { setTab("File"); void file.open(path); }} />}</div>
				<div className="small muted work-padding">M marks files the agent changed.</div>
			</section>
			<Separator {...treePanel} />
			<section className="card work-code" aria-label="Code and results">
				<div className="work-tabs">{(["File", "Change", "Output"] as const).filter((name) => name === "File" || (name === "Change" ? proposal && proposal.state !== "pending" : output)).map((name) => <button key={name} className="btn" type="button" aria-pressed={tab === name} onClick={() => setTab(name)} title={name === "File" ? file.document?.path : undefined}>{name === "File" ? file.document?.path.split("/").at(-1) ?? "File" : name}</button>)}</div>
				{proposal && (tab === "Change" || proposal.state === "pending") && <section className="work-proposal" aria-label="Agent change">
					<div className="work-result-heading">
						<span>{proposal.isNew ? "New file" : "Proposed change to"} <span className="mono">{proposal.path}</span></span>
						{proposal.state === "pending" ? <div className="work-actions">
							<button type="button" className="btn btn-primary" disabled={resolving} onClick={() => void resolve(true)}>Accept</button>
							<button type="button" className="btn" disabled={resolving} onClick={() => void resolve(false)}>Reject</button>
						</div> : <span className="pill">{proposal.state === "accepted" ? "Applied" : "Discarded"}</span>}
					</div>
					<div className="work-diff mono">{proposal.diff.map((line, index) =>
						<div key={index} className={`work-diff-line ${line.kind}`}>
							<span>{line.kind === "add" ? "+" : line.kind === "del" ? "−" : ""}</span>
							<span className="muted">{line.line}</span><span>{line.text || " "}</span>
						</div>)}</div>
				</section>}
				<div className="work-code-body" hidden={tab !== "File"}>
					{file.document ? <><div className="work-edit-heading"><span className="work-path">Editing {file.document.path}</span><span className={`pill ${dirty ? "warn" : ""}`}>{dirty ? "Unsaved" : "Saved"}</span><span className="small muted work-save-hint">Saves on its own. Ctrl+S saves now.</span></div>
					{file.document.conflict && <div className="work-notice">The agent changed this file.<button className="btn" type="button" onClick={() => void file.reload()}>Reload</button></div>}
					<Editor path={file.document.path} text={file.document.text} onChange={file.edit} onSave={() => void file.save().catch(report)} /></> : <p className="muted work-padding">Open a file from the list.</p>}
				</div>
				{tab === "Output" && <div className="work-result">{output?.type === "step" ? <><div className="work-result-heading"><span className="mono">{output.tool}</span><span className="mono">{output.target}</span></div><div className="mono work-output">{output.result.split(/\r?\n/).map((line, index) => <div key={index} className={/fail|error/i.test(line) ? "tone-bad" : /pass/i.test(line) ? "tone-ok" : ""}>{line || " "}</div>)}</div></> : <p className="muted">No tool output yet.</p>}</div>}
			</section>
			<Separator {...chatPanel} />
			<section className="card work-conversation" aria-label="Conversation" style={{ "--panel-width": chatPanel.width + "px" } as React.CSSProperties}>
				<select className="input work-picker" aria-label="Session" value={active?.id ?? ""} onFocus={() => { void list().catch(report); }}
					onChange={(event) => void manage(event.target.value)}>
					{!active && <option value="">New session</option>}
					{choices.map((row) => <option key={row.id} value={row.id}>{row.title}</option>)}
					<option value="new">+ New session</option>
					{active && <><option value="rename">Rename this session…</option><option value="delete">Delete this session…</option></>}
				</select>
				{active && (active.agent !== props.agent || active.server !== props.server) && <div className="small muted">Session uses {active.agent} · {active.server}</div>}
				<dl className="live-figures">{cells.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
				<div className="work-heading">
					<span className={`pill ${state.status === "working" ? "warn" : state.status === "waiting" ? "tint" : ""}`}>{state.status === "working" ? "Working" : state.status === "waiting" ? "Waiting for you" : "Idle"}</span>
					<label className="check work-ask"><input type="checkbox" checked={askFirst} onChange={(event) => {
						const next = event.target.checked;
						setAskFirst(next);
						if (session.current) void api.setAskFirst(session.current, next).catch(report);
					}} />Ask me before edits</label>
				</div>
				<div className="work-feed" ref={feed} onScroll={() => { const node = feed.current; if (node) pinned.current = node.scrollHeight - node.scrollTop - node.clientHeight < 28; }}>
					{!state.items.some((item) => item.type !== "proposal") && <p className="muted">Start a session. Type what you want this agent to do in the box below.</p>}
					{state.items.map((item) => <Feed item={item} key={`${item.type}:${item.id}`} waiting={state.status === "waiting"} answer={async (id, text) => { if (session.current) await api.answerSession(session.current, id, text); }} />)}
					{state.status === "working" && <div role="status">Agent is working…<div className="small muted work-live">{state.stream.split(/\r?\n/).slice(-3).join("\n")}</div></div>}
				</div>
				<div className="work-compose"><div className="work-quick">{["Fix the failing tests", "Run the simulation again"].map((text) => <button type="button" className="btn" key={text} disabled={sending || opening} onClick={() => void send(text)}>{text}</button>)}</div>
					<form className="work-message" onSubmit={(event) => { event.preventDefault(); void send(message); }}><input aria-label="Message to agent" placeholder="Tell the agent what to do" className="input" value={message} onChange={(event) => setMessage(event.target.value)} /><div className="work-actions"><button className="btn btn-primary" type="submit" disabled={!message.trim() || sending || opening}>Send</button><button className="btn btn-danger" type="button" disabled={state.status === "idle"} onClick={() => { if (session.current) void api.stopSession(session.current).catch(report); }}>Stop</button></div></form>
				</div>
			</section>
		</div>
	</div>;
}
