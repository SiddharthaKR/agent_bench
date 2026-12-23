import { t, tMessage, japanese } from "../i18n.ts";
import { sessionIdentity } from "../agent-choice.ts";
import { saveBeforeFactory } from "./factory-send.ts";
import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import type { ScreenProps } from "../App.tsx";
import type { SessionEvent, TreeNode } from "../../../src/shared/api.ts";
import { api, listen, sessionEventsUrl } from "../api.ts";
import { BottomPanel, type BottomTab } from "./BottomPanel.tsx";
import { Markdown } from "../markdown.tsx";
import { MarkdownPreviewToggle } from "./MarkdownPreviewToggle.tsx";
import { Editor } from "./Editor.tsx";
import { appendSelectionDraft, type EditorSelection } from "./editor-selection.ts";
import { WaveView } from "./WaveView.tsx";
import { SavedRunView } from "./SavedRunView.tsx";
import { FileMenu } from "./FileMenu.tsx";
import { ImagePreview } from "./ImagePreview.tsx";
import { Feed } from "./Feed.tsx";
import { fetchGitStatus, parseUnifiedDiff, type GitStatusResponse } from "./git.ts";
import { TryBothView } from "./TryBothView.tsx";
import { canTryOnBoth, defaultTryServers, startTryBoth } from "./try-both.ts";
import { proposeSessionSkill, saveSessionLearnedSkill } from "./skill-learn.ts";
import { initialState, pendingCommandFor, pendingEdits, reduce, type ProposalEvent } from "./reduce.ts";
import { SearchBox } from "./SearchBox.tsx";
import { isDirty } from "./tabs.ts";
import { useFile } from "./useFile.ts";
import { formatContextCell, initialFigures, readFigures, recordFigure } from "./figures.ts";
import { Separator, usePanel } from "./Separator.tsx";
import { rememberedSession } from "./preferences.ts";
import { approvePlan, type RestoreTarget, type SessionMode } from "./safety.ts";
import { hasFolderBridge, pickFolder } from "./folder-bridge.ts";
import { StarterDialog } from "../starters/StarterDialog.tsx";
import { NotesDialog } from "./NotesDialog.tsx";
import { HandoffDialog } from "./HandoffDialog.tsx";
import { factoryResultDraft, handoffContext, handoffDraft, handoffFor, observeHandoff, type FactoryHandoff } from "./factory-handoff.ts";
import { FACTORY_CHOICE, workChoices } from "../agent-choice.ts";
import ContextualTutorial from "../guide/ContextualTutorial.tsx";
import { freeRtlTutorialFolder, RTL_TUTORIAL_FILES } from "../guide/rtl-example.ts";
import { buildChatNotesSource } from "./notes.ts";
import { RepoMapTree } from "./RepoMapTree.tsx";
import { ContextChips, prepareMessageWithSessionChips, selectionKey, type ChatContext, type ChatSessionRef } from "./context-chips.tsx";
import { SessionPicker } from "./SessionPicker.tsx";
import { EffortSelect, type Effort } from "./EffortSelect.tsx";
import { Closable, closedPanels, PanelClose, ReopenBar, SectionHeader, usePanelsOpen } from "./panel-visibility.tsx";
import { compactSession, createSessionWithMode, fetchSessionSummary, lastSession, listCheckpoints, previewRestore, restoreCheckpoint, sessionRequest, setSessionEffort, setSessionMode, type SessionInfo } from "./sessions.ts";
import {
	addProjectCommand,
	commandResultOnData,
	commandResultOnExit,
	commandResultOnStart,
	commandStatusLabel,
	createProjectTemplate,
	fetchProjectCommands,
	fetchRepoMap,
	initialCommandResults,
	type CommandResults,
	type ProjectCommandsState,
	type RepoMapResponse,
} from "./project-commands.ts";
import type { TerminalEvent } from "./terminal.ts";
import "./work.css";

function hasPath(nodes: TreeNode[], path: string): boolean {
	return nodes.some((node) => node.path === path || (node.children && hasPath(node.children, path)));
}

function relativeToFolder(folder: string, target: string): string {
	const normFolder = folder.replace(/\\/g, "/").replace(/\/+$/, "");
	const normTarget = target.replace(/\\/g, "/");
	if (normTarget.toLowerCase().startsWith(normFolder.toLowerCase() + "/")) {
		return normTarget.slice(normFolder.length + 1);
	}
	return normTarget;
}

/** Height of one file tree row in px; must match .work-tree-row in work.css. */
const TREE_ROW_HEIGHT = 28;

function Tree({ nodes, depth = 0, selected, modified, open, sticky = true }: {
	nodes: TreeNode[]; depth?: number; selected?: string; modified: string[]; open: (path: string) => void; sticky?: boolean;
}) {
	const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
	return <>{nodes.map((node) => {
		const directory = node.children !== undefined;
		const expanded = !(collapsed[node.path] ?? depth > 0);
		return <div key={node.path}>
			{/* An open folder's row sticks at the top while its contents scroll (stacked under its parents). */}
			<button type="button" className={`btn btn-ghost work-tree-row${sticky && directory && expanded ? " work-tree-sticky" : ""}`}
				style={{ paddingLeft: depth * 16, ...(sticky && directory && expanded ? { top: depth * TREE_ROW_HEIGHT, zIndex: 20 - depth } : {}) }}
				aria-expanded={directory ? expanded : undefined} aria-current={!directory && selected === node.path ? "true" : undefined}
				title={node.path} onClick={() => directory ? setCollapsed({ ...collapsed, [node.path]: expanded }) : open(node.path)}>
				<span aria-hidden="true">{directory ? expanded ? "▾" : "▸" : ""}</span><span className="work-tree-name">{node.name}</span>
				{modified.includes(node.path) && <strong className="tone-warn" aria-label={t("Agent changed this file")}>M</strong>}
			</button>
			{directory && expanded && <Tree nodes={node.children ?? []} depth={depth + 1} selected={selected} modified={modified} open={open} sticky={sticky} />}
		</div>;
	})}</>;
}

export function WorkScreen(props: ScreenProps & { onTraceSession?: (id: string) => void }) {
	const treePanel = usePanel("tree");
	const chatPanel = usePanel("chat");
	const bottomPanel = usePanel("bottom");
	const commandsPanel = usePanel("commands");
	const changesPanel = usePanel("changes");
	const repoMapPanel = usePanel("repoMap");
	const { open: shown, setOpen: setShown, folded, toggleFold } = usePanelsOpen();
	// The file tree absorbs height changes above the lower panels while it is visible.
	const hasFileTree = shown.files && !folded.files;
	const [bottomOpen, setBottomOpen] = useState(true);
	const [bottomTab, setBottomTab] = useState<BottomTab>("Terminal");
	const [filesOpen, setFilesOpen] = useState(false);
	const [tutorialKind, setTutorialKind] = useState<"network" | "rtl" | null>(null);
	const guidesEnabled = !japanese && props.config.guides !== false && props.settings.guides;
	useEffect(() => { if (!guidesEnabled) setTutorialKind(null); }, [guidesEnabled]);
	const [choices, setChoices] = useState<SessionInfo[]>([]);
	const [active, setActive] = useState<SessionInfo | null>(null);
	const [opening, setOpening] = useState(false);
	const pendingNewFile = useRef<string | null>(null);
	/** Path of a new-file proposal whose own tab is in front, or null when a real file tab is. */
	const [viewProposal, setViewProposal] = useState<string | null>(null);
	const shownProposals = useRef(new Set<string>());
	const [state, dispatch] = useReducer(reduce, undefined, initialState);
	const [metrics, setMetrics] = useState(initialFigures);
	const [now, setNow] = useState(() => performance.now());
	// Keep this callback's identity stable: the parent passes a new arrow each render, and reset/select
	// (and so the effect that reopens the session) depend on it. A changing identity re-ran that effect
	// on every parent render, which reset the chat in a loop and made it flicker.
	const traceSessionRef = useRef(props.onTraceSession);
	traceSessionRef.current = props.onTraceSession;
	const onTraceSession = useCallback((id: string) => traceSessionRef.current?.(id), []);
	useEffect(() => {
		if (state.status !== "working" && state.status !== "waiting") return;
		const timer = window.setInterval(() => setNow(performance.now()), 250);
		return () => window.clearInterval(timer);
	}, [state.status]);
	const figures = readFigures(metrics, now);
	const server = props.config.servers.find((candidate) => candidate.id === (active?.server ?? props.server));
	// The session reports the budget it trims to (config.json, or the length LM Studio loaded the model with).
	const limit = state.usage?.contextLimit ?? null;
	const contextCell = formatContextCell(figures.context, limit);
	const cells: { label: string; value: string; warn?: boolean; title?: string }[] = [
		// Live while the model writes; "waiting…" before its first token; the last turn's speed afterwards.
		{ label: "Speed", value: `${figures.speed !== null ? `${figures.speed.toFixed(1)} ~tok/s${state.status === "working" ? "" : ` ${t("(last)")}`}` : state.status === "working" ? t("waiting…") : "—"}${state.speculativeActive ? ` · ${t("draft on")}` : ""}`, title: "Generated tokens per second (estimated). Before the first token the model is loading or reading the prompt." },
		{ label: "First token", value: figures.first === null ? "—" : `${figures.first.toFixed(2)} s` },
		{ label: "Context", value: contextCell.text, warn: contextCell.warn, title: contextCell.title },
		{ label: "Step and time", value: figures.elapsed === null ? "—" : `${figures.steps} · ${Math.floor(figures.elapsed)} s` },
	];
	const [folderInput, setFolderInput] = useState(props.folder);
	const [tree, setTree] = useState<TreeNode[]>([]);
	const treeRef = useRef(tree);
	treeRef.current = tree;
	const [treeError, setTreeError] = useState("");
	const [loadingTree, setLoadingTree] = useState(false);
	const [projectCommands, setProjectCommands] = useState<ProjectCommandsState | null>(null);
	const [commandResults, setCommandResults] = useState<CommandResults>({});
	const [externalRun, setExternalRun] = useState<{ key: number; name: string; command: string } | null>(null);
	const externalRunKey = useRef(0);
	const [preset,setPreset] = useState("");
	const [addCmdOpen, setAddCmdOpen] = useState(false);
	const [addCmdName, setAddCmdName] = useState("");
	const [addCmdRun, setAddCmdRun] = useState("");
	const [addCmdLabel, setAddCmdLabel] = useState("");
	const [addCmdSeconds, setAddCmdSeconds] = useState("600");
	const [addCmdAgentTool, setAddCmdAgentTool] = useState(false);
	const [addCmdBusy, setAddCmdBusy] = useState(false);
	const [addCmdError, setAddCmdError] = useState("");
	const [starterMode, setStarterMode] = useState<"setup" | "new-project" | null>(null);
	const [notesSource, setNotesSource] = useState<string | null>(null);
	const [suggestedDraft, setSuggestedDraft] = useState<string | null>(null);
	const [draftAccepted, setDraftAccepted] = useState(false);
	useEffect(() => {
		setSuggestedDraft(null);
		setDraftAccepted(false);
		if (!props.settings.speculativeDecoding || !server?.isLmStudio || server.draftModel) return;
		let cancelled = false;
		void fetch(`/api/servers/${encodeURIComponent(server.id)}/draft-suggestion`)
			.then((r) => (r.ok ? r.json() as Promise<{ suggestedDraft?: string }> : Promise.resolve({} as { suggestedDraft?: string })))
			.then((data) => { if (!cancelled && data.suggestedDraft) setSuggestedDraft(data.suggestedDraft); })
			.catch(() => {});
		return () => { cancelled = true; };
	}, [props.settings.speculativeDecoding, server?.id, server?.isLmStudio, server?.draftModel]);
	const [repoMap, setRepoMap] = useState<RepoMapResponse | null>(null);
	const [repoMapBusy, setRepoMapBusy] = useState(false);
	const [repoMapError, setRepoMapError] = useState("");
	const [gitStatus, setGitStatus] = useState<GitStatusResponse | null>(null);
	const [askFirst, setAskFirst] = useState(true);
	const askRef = useRef(askFirst);
	askRef.current = askFirst;
	const [yolo, setYolo] = useState(false);
	const [changingYolo, setChangingYolo] = useState(false);
	const [mode, setMode] = useState<SessionMode>("act");
	const modeRef = useRef<SessionMode>(mode);
	modeRef.current = mode;
	const [effort, setEffort] = useState<Effort>("");
	const effortRef = useRef(effort);
	effortRef.current = effort;
	const [workOnBranch, setWorkOnBranch] = useState(false);
	const branchRef = useRef(workOnBranch);
	branchRef.current = workOnBranch;
	const [tryPickerOpen, setTryPickerOpen] = useState(false);
	const [tryServers, setTryServers] = useState<[string, string]>(() => defaultTryServers(props.config.servers, props.server));
	const [tryBothId, setTryBothId] = useState<string | null>(null);
	const [previewPaths, setPreviewPaths] = useState<Set<string>>(() => new Set());
	const [selection, setSelection] = useState<EditorSelection | null>(null);
	// Chips above the chat box: the open file and the selection go with each message unless removed (×).
	const [removedFile, setRemovedFile] = useState("");
	const [removedSelection, setRemovedSelection] = useState("");
	const [sessionChips, setSessionChips] = useState<ChatSessionRef[]>([]);
	const sessionChipsRef = useRef(sessionChips);
	sessionChipsRef.current = sessionChips;
	useEffect(() => {
		if (!props.settings.chatExtras) setSessionChips([]);
	}, [props.settings.chatExtras]);
	const chatContext = useRef<ChatContext>({});
	const [tryBusy, setTryBusy] = useState(false);
	const [message, setMessage] = useState("");
	// REL3-J: a reviewed plan from an FPGA Agent reply, held in memory for one new Factory chat in the same project.
	const [handoffReview, setHandoffReview] = useState<FactoryHandoff | null>(null);
	const [handoff, setHandoff] = useState<FactoryHandoff | null>(null);
	const handoffRef = useRef(handoff);
	handoffRef.current = handoff;
	const pendingHandoff = useRef<FactoryHandoff | null>(null);
	// Provenance only, keyed by the actual destination session. No findings, permissions or draft survive reset.
	const handoffOrigins = useRef(new Map<string, { session: string; title: string; folder: string }>());
	const messageInput = useRef<HTMLTextAreaElement>(null);
	const [sending, setSending] = useState(false);
	const [resolving, setResolving] = useState(false);
	const [compacting, setCompacting] = useState(false);
	const [confirmClose, setConfirmClose] = useState<string | null>(null);
	const [jump, setJump] = useState<{ path: string; line: number; key: number } | null>(null);
	const [sourceTarget, setSourceTarget] = useState<{ folder: string; path: string; line: number } | null>(null);
	const session = useRef<string | null>(null);
	const creating = useRef<Promise<string | null> | null>(null);
	const close = useRef<(() => void) | null>(null);
	const generation = useRef(0);
	const treeRequest = useRef(0);
	const feed = useRef<HTMLDivElement>(null);
	const root = useRef<HTMLDivElement>(null);
	const searchInput = useRef<HTMLInputElement>(null);
	const pinned = useRef(true);
	const currentFolder = useRef(props.folder);
	currentFolder.current = props.folder;
	const folderNote = useRef<string | null>(null);
	const report = useCallback((error: unknown) => {
		const text = error instanceof Error ? error.message : String(error);
		// A late answer about a folder the app has already left (the missing-folder fallback below).
		const missing = /^The folder (.+) does not exist\./.exec(text);
		if (missing && missing[1] !== currentFolder.current) return;
		dispatch({ type: "note", id: `local-${crypto.randomUUID()}`, text, tone: "bad" });
	}, []);
	const file = useFile(props.folder, report);
	useEffect(() => {
		const onOpenFolder = (event: Event) => {
			const next = (event as CustomEvent<string>).detail;
			if (typeof next === "string" && next) {
				void file.flush().then(() => {
					setShown("files", true);
					if (folded.files) toggleFold("files");
					if (treePanel.width === 0) treePanel.resize(null);
					setFilesOpen(true);
					props.setFolder(next);
				}).catch(report);
			}
		};
		window.addEventListener("agent-bench:open-folder", onOpenFolder);
		return () => window.removeEventListener("agent-bench:open-folder", onOpenFolder);
	}, [file.flush, props.setFolder, report, setShown, folded.files, toggleFold, treePanel.width, treePanel.resize]);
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
		setYolo(false);
		setChangingYolo(false);
		setMessage("");
		setSessionChips([]);
		setHandoffReview(null);
		setHandoff(null);
		setMetrics(initialFigures());
		onTraceSession?.("");
		pinned.current = true;
		dispatch({ type: "reset" });
	}, [onTraceSession]);
	const loadTree = useCallback(async () => {
		const version = ++treeRequest.current;
		setLoadingTree(true);
		try {
			const nodes = await api.tree(props.folder);
			if (version === treeRequest.current) { setTree(nodes); setTreeError(""); }
		} catch (error) {
			if (version !== treeRequest.current) return;
			const message = error instanceof Error ? error.message : String(error);
			// A remembered folder that was deleted or renamed (or came from another machine): go back to the
			// app's default folder instead of failing every request for it.
			const fallback = props.config.defaultFolder;
			if (/does not exist/.test(message) && fallback && fallback !== props.folder) {
				folderNote.current = `${props.folder} no longer exists, so the app opened ${fallback} instead.`;
				props.setFolder(fallback);
				return;
			}
			setTreeError(tMessage(message));
			report(error);
		} finally { if (version === treeRequest.current) setLoadingTree(false); }
	}, [props.folder, props.config.defaultFolder, props.setFolder, report]);

	/** After a rename or delete in the tree: close the tabs it moved, and reopen the active one at its new path. */
	const moveTabs = useCallback((from: string, to?: string) => {
		const under = (path: string) => path === from || path.startsWith(`${from}/`);
		const reopen = file.active && under(file.active) && to ? to + file.active.slice(from.length) : undefined;
		for (const tab of file.tabs) if (under(tab.path)) file.close(tab.path);
		if (reopen) void file.open(reopen);
	}, [file]);

	const loadGitStatus = useCallback(async () => {
		try {
			const status = await fetchGitStatus(props.folder);
			setGitStatus(status);
		} catch {
			setGitStatus(null);
		}
	}, [props.folder]);

	const loadProjectCommands = useCallback(async () => {
		try {
			const next = await fetchProjectCommands(props.folder);
			setProjectCommands(next);
			setCommandResults((prev) => {
				const init = initialCommandResults(next.commands.map((c) => c.name));
				for (const name of Object.keys(init)) {
					if (prev[name]) init[name] = prev[name];
				}
				return init;
			});
		} catch (error) {
			report(error);
		}
	}, [props.folder, report]);

	// Files added, removed or renamed outside the app (file manager, git, a tool) show up without a manual refresh.
	useEffect(() => {
		let timer: ReturnType<typeof setTimeout> | undefined;
		const reload = () => {
			clearTimeout(timer);
			timer = setTimeout(() => { void loadTree(); void loadGitStatus(); }, 150);
		};
		const stop = listen<{ type: string }>(`/api/tree/events?folder=${encodeURIComponent(props.folder)}`, reload);
		// A running workflow says so on every state change; one reload per burst is enough.
		const onWorkflowFilesChanged = (event: Event) => { if ((event as CustomEvent<string>).detail === props.folder) reload(); };
		window.addEventListener("focus", reload);
		window.addEventListener("agent-bench:workflow-files-changed", onWorkflowFilesChanged);
		return () => { stop(); clearTimeout(timer); window.removeEventListener("focus", reload); window.removeEventListener("agent-bench:workflow-files-changed", onWorkflowFilesChanged); };
	}, [props.folder, loadTree, loadGitStatus]);

	const handleCommandEvent = useCallback((name: string, event: TerminalEvent) => {
		if (event.type === "data") {
			setCommandResults((prev) => commandResultOnData(prev, name, event.text));
		} else if (event.type === "exit") {
			setCommandResults((prev) => commandResultOnExit(prev, name, event.code));
		}
	}, []);

	const runProjectCmd = (name: string, cmd: string) => {
		setBottomTab("Terminal");
		setBottomOpen(true);
		setCommandResults((prev) => commandResultOnStart(prev, name));
		setExternalRun({ key: ++externalRunKey.current, name, command: cmd });
	};

	const loadRepoMap = async () => {
		setRepoMapBusy(true);
		setRepoMapError("");
		try {
			const recent = [
				...(file.document?.path ? [file.document.path] : []),
				...state.files,
			];
			setRepoMap(await fetchRepoMap(props.folder, recent));
		} catch (error) {
			setRepoMapError(error instanceof Error ? error.message : String(error));
		} finally {
			setRepoMapBusy(false);
		}
	};

	useEffect(() => {
		setFolderInput(props.folder);
		setTree([]);
		setConfirmClose(null);
		setProjectCommands(null);
		setCommandResults({});
		setRepoMap(null);
		setRepoMapError("");
		setGitStatus(null);
		setWorkOnBranch(false);
		setAddCmdOpen(false);
		void loadTree();
		void loadProjectCommands();
		void loadGitStatus();
		return () => { ++treeRequest.current; };
	}, [props.folder, loadTree, loadProjectCommands, loadGitStatus]);
	useEffect(() => {
		const container = root.current?.parentElement;
		if (!container) return;
		const observer = new MutationObserver(() => {
			if (container.hidden) void fileRef.current.flush().catch(report);
		});
		observer.observe(container, { attributes: true, attributeFilter: ["hidden"] });
		return () => observer.disconnect();
	}, [report]);
	useEffect(() => {
		const shortcuts = (event: KeyboardEvent) => {
			if (root.current?.closest("[hidden]")) return;
			if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "f") {
				event.preventDefault();
				event.stopPropagation();
				setFilesOpen(true);
				setTimeout(() => searchInput.current?.focus(), 0);
				return;
			}
			if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
				event.preventDefault();
				event.stopPropagation();
				void fileRef.current.save().catch(report);
			}
		};
		window.addEventListener("keydown", shortcuts, true);
		return () => window.removeEventListener("keydown", shortcuts, true);
	}, [report]);
	useLayoutEffect(() => {
		if (pinned.current && feed.current) feed.current.scrollTop = feed.current.scrollHeight;
	}, [state.items, state.stream, state.status]);
	const receive = useCallback((event: SessionEvent) => {
		dispatch(event);
		const time = performance.now();
		setMetrics((previous) => recordFigure(previous, event, time));
		if (event.type === "file") {
			const shouldOpen = pendingNewFile.current === event.path;
			if (shouldOpen) pendingNewFile.current = null;
			void fileRef.current.changed(event.path);
			if (shouldOpen) { setViewProposal(null); void fileRef.current.open(event.path); }
			if (!hasPath(treeRef.current, event.path)) void loadTree();
			void loadGitStatus();
		} else if (event.type === "status" && event.state === "idle") pendingNewFile.current = null;
	}, [loadTree, loadGitStatus]);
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
			setYolo(info.yolo === true);
			setMode(info.mode ?? "act"); setEffort((info.effort ?? "") as Effort);
			lastSession(props.folder, id);
			onTraceSession?.(id);
			close.current = listen<SessionEvent>(sessionEventsUrl(id), (event) => { if (version === generation.current) receive(event); });
			return info;
		} catch (error) { if (version === generation.current) report(error); }
		finally { if (version === generation.current) setOpening(false); }
	}, [props.folder, receive, reset, report, onTraceSession]);
	const previous = useRef({ folder: "", agent: "", factory: false, server: "", model: "" });
	useEffect(() => {
		const changedSettings = previous.current.folder === props.folder &&
			(previous.current.agent !== props.agent || previous.current.factory !== Boolean(props.factory) || previous.current.server !== props.server || previous.current.model !== props.model);
		previous.current = { folder: props.folder, agent: props.agent, factory: Boolean(props.factory), server: props.server, model: props.model };
		reset();
		setChoices([]);
		// Said after the reset, which clears the chat: why the app moved to another folder.
		if (folderNote.current) {
			dispatch({ type: "note", id: `local-${crypto.randomUUID()}`, text: folderNote.current, tone: "bad" });
			folderNote.current = null;
		}
		// REL3-J: a plan sent from an FPGA Agent opens a blank Factory chat in the same project, never an earlier one.
		const handed = pendingHandoff.current;
		pendingHandoff.current = null;
		if (handed?.destination && !props.factory && props.agent === "fpga" && handed.folder === props.folder) {
			const destination = handed.destination.session;
			void select(destination).then((info) => {
				if (info && !info.factory && info.agent === "fpga" && session.current === destination && currentFolder.current === handed.folder) {
					setHandoff(handed);
					setMessage(handed.task);
				}
			});
			return () => { ++generation.current; close.current?.(); };
		}
		if (handed && !handed.destination && props.factory && handed.folder === props.folder) {
			setHandoff(handed);
			setMessage(handed.task);
			lastSession(props.folder, "");
			void list().catch(report);
			return () => { ++generation.current; close.current?.(); };
		}
		const version = generation.current;
		const remembered = changedSettings ? lastSession(props.folder, "") : lastSession(props.folder);
		setOpening(true);
		void list().then((rows) => {
			if (version !== generation.current) return;
			const id = rememberedSession(rows, remembered, Boolean(props.factory));
			if (id) void select(id);
			else setOpening(false);
		}).catch((error) => { if (version === generation.current) { setOpening(false); report(error); } });
		return () => { ++generation.current; close.current?.(); };
	}, [props.agent, props.factory, props.server, props.model, props.folder, list, reset, select, report]);
	/** Rename or delete any saved session from its row in the session picker. */
	const manageRow = async (action: "rename" | "delete", row: { id: string; title: string }) => {
		const version = generation.current;
		const isOpen = row.id === session.current;
		try {
			if (action === "rename") {
				const title = window.prompt(t("Session title"), row.title)?.trim();
				if (!title || title === row.title) return;
				const updated = await sessionRequest<SessionInfo>("/" + row.id, "PUT", title);
				if (isOpen && version === generation.current) setActive(updated);
			} else {
				if (!window.confirm(japanese ? `セッション「${row.title}」を削除しますか？チャット履歴は削除されますが、プロジェクトファイルは変更されません。` : `Delete the session "${row.title}"? Its chat history is removed; project files are not touched.`)) return;
				await sessionRequest("/" + row.id, "DELETE");
				if (isOpen && version === generation.current) await select("");
			}
			await list();
		} catch (error) { if (version === generation.current) report(error); }
	};
	const continueFrom = async (row: { id: string; title: string }) => {
		if (opening) return;
		const version = generation.current;
		setOpening(true);
		try {
			const result = await createSessionWithMode({
				agent: props.agent,
				...(props.factory ? { factory: true } : {}),
				folder: props.folder,
				server: props.server,
				model: props.model,
				askFirst: askRef.current,
				mode: modeRef.current,
				loadNotes: props.settings.loadNotes,
				projectContext: props.settings.projectContext,
				verifyAfterEdit: props.settings.verifyAfterEdit,
				tclCheck: props.settings.tclCheck,
				notesLimit: props.settings.notesLimit,
				ipPins: props.settings.ipPins,
				compileAfterEdit: props.settings.compileAfterEdit,
				vivadoLogDigest: props.settings.vivadoLogDigest,
				errorLibraryHints: props.settings.errorLibraryHints,
				collectErrorCandidates: props.settings.collectErrorCandidates,
				askRemote: props.settings.askRemote,
				speculativeDecoding: props.settings.speculativeDecoding,
				escalate: props.settings.escalate,
				...(branchRef.current ? { branch: true } : {}),
				continueFrom: row.id,
			});
			if (version !== generation.current) return;
			await list();
			await select(result.id);
		} catch (error) {
			if (version === generation.current) { setOpening(false); report(error); }
		}
	};
	const factorySending = useRef(false);
	const send = async (text: string) => {
		if (!text.trim() || !props.model || opening || changingYolo) return;
		const version = generation.current;
		// REL3-G3: a Factory task reads the saved files, so the editor's saves land first; a second click waits for the first.
		const factory = session.current ? Boolean(active?.factory) : Boolean(props.factory);
		if (factory && factorySending.current) return;
		if (factory) factorySending.current = true;
		setSending(true);
		try {
			if (factory) {
				const blocked = await saveBeforeFactory({ tabs: file.tabsNow, flush: file.flush });
				if (version !== generation.current) return;
				if (blocked) { report(new Error(blocked)); return; }
			}
			let id = session.current;
			if (!id) {
				if (!creating.current) creating.current = (async () => {
					const initialAsk = askRef.current;
					const initialMode = modeRef.current;
					const initialBranch = branchRef.current;
					const result = await createSessionWithMode({
						agent: props.agent,
						...(props.factory ? { factory: true } : {}),
						folder: props.folder,
						server: props.server,
						model: props.model,
						askFirst: initialAsk,
						...(yolo ? { yolo: true } : {}),
						mode: initialMode, ...(effortRef.current ? { effort: effortRef.current } : {}),
						loadNotes: props.settings.loadNotes,
						projectContext: props.settings.projectContext,
						verifyAfterEdit: props.settings.verifyAfterEdit,
						tclCheck: props.settings.tclCheck,
						notesLimit: props.settings.notesLimit,
						vivadoLogDigest: props.settings.vivadoLogDigest,
						errorLibraryHints: props.settings.errorLibraryHints,
						collectErrorCandidates: props.settings.collectErrorCandidates,
						askRemote: props.settings.askRemote,
						speculativeDecoding: props.settings.speculativeDecoding,
						escalate: props.settings.escalate,
						...(initialBranch ? { branch: true } : {}),
					});
					if (version !== generation.current) return null;
					session.current = result.id;
					lastSession(props.folder, result.id);
					onTraceSession?.(result.id);
					close.current = listen<SessionEvent>(sessionEventsUrl(result.id), (event) => { if (version === generation.current) receive(event); });
					if (initialAsk !== askRef.current) await api.setAskFirst(result.id, askRef.current);
					if (initialMode !== modeRef.current) await setSessionMode(result.id, modeRef.current);
					return result.id;
				})();
				id = await creating.current;
			}
			if (!id || version !== generation.current) return;
			const handed = handoffRef.current;
			const payload = await prepareMessageWithSessionChips(
				text,
				handed ? { ...chatContext.current, sessions: [handoffContext(handed)] } : chatContext.current,
				sessionChipsRef.current,
				fetchSessionSummary,
				() => setSessionChips([]),
			);
			if (version !== generation.current) return;
			await api.sendMessage(id, payload, text.trim());
			if (version === generation.current) {
				// Used once: later turns of this chat carry no plan.
				if (handed) {
					if (!handed.destination) handoffOrigins.current.set(id, { session: handed.source, title: handed.sourceTitle, folder: handed.folder });
					setHandoff(null);
				}
				setMessage((draft) => draft === text ? "" : draft);
				const rows = await list();
				if (version === generation.current) setActive(rows.find((row) => row.id === id) ?? null);
			}
		} catch (error) { if (version === generation.current) { creating.current = null; report(error); } }
		finally { if (factory) factorySending.current = false; if (version === generation.current) setSending(false); }
	};
	// File edits wait on their own editor tab. Commands wait in the chat feed, on the step that asked.
	// REL3-J: offered on an FPGA Agent chat that has a session, when FPGA Factory is available; never inside Factory.
	const factoryOffered = Boolean(session.current && props.chooseAgent && (active?.agent ?? props.agent) === "fpga" && !(active?.factory ?? props.factory) && workChoices(props.config.agents, props.agent).some((c) => c.value === FACTORY_CHOICE && !c.disabled));
	const origin = session.current ? handoffOrigins.current.get(session.current) : undefined;
	const returnOffered = Boolean(origin && origin.folder === props.folder && (active?.factory ?? props.factory) && props.chooseAgent);
	const edits = pendingEdits(state.items);
	const pendingDiffPaths = new Set(edits.map((p) => p.path));
	const newFileProposals = edits.filter((p) => p.isNew && !file.tabs.some((t) => t.path === p.path));
	const viewing = newFileProposals.find((p) => p.path === viewProposal);
	const activeEdit = viewing ?? (viewProposal === null ? edits.find((p) => !p.isNew && p.path === file.active) : undefined);
	const openProposalTab = edits.map((p) => p.id).join();
	useEffect(() => {
		for (const p of edits) {
			if (shownProposals.current.has(p.id)) continue;
			shownProposals.current.add(p.id);
			if (p.isNew && !file.tabs.some((t) => t.path === p.path)) setViewProposal(p.path);
			else { setViewProposal(null); void fileRef.current.open(p.path).catch(report); }
		}
	}, [openProposalTab]);
	const resolve = async (proposal: ProposalEvent, accept: boolean) => {
		if (!session.current) return;
		const acceptedNewFile = accept && proposal.isNew && proposal.kind !== "command";
		const acceptedPath = proposal.path;
		if (acceptedNewFile) pendingNewFile.current = acceptedPath;
		setResolving(true);
		try { await api.resolveProposal(session.current, proposal.id, accept); }
		catch (error) {
			if (pendingNewFile.current === acceptedPath) pendingNewFile.current = null;
			report(error);
		}
		finally { setResolving(false); }
	};
	const openAtLine = useCallback((targetPath: string, line?: number) => {
		const rel = relativeToFolder(props.folder, targetPath);
		void fileRef.current.open(rel).then(() => {
			if (line !== undefined) setJump((prev) => ({ path: rel, line, key: (prev?.key ?? 0) + 1 }));
		});
	}, [props.folder]);
	const { folder, setFolder } = props;
	useEffect(() => {
		const onOpenSource = (event: Event) => {
			const target = (event as CustomEvent<NonNullable<typeof sourceTarget>>).detail;
			if (target.folder === folder) setSourceTarget(target);
			else void file.flush().then(() => {
				setSourceTarget(target);
				setFolder(target.folder);
			}).catch(report);
		};
		window.addEventListener("agent-bench:open-source", onOpenSource);
		return () => window.removeEventListener("agent-bench:open-source", onOpenSource);
	}, [file.flush, folder, setFolder, report]);
	useEffect(() => {
		if (sourceTarget?.folder !== folder) return;
		setSourceTarget(null);
		openAtLine(sourceTarget.path, sourceTarget.line);
	}, [sourceTarget, folder, openAtLine]);
	const requestCloseTab = (path: string) => {
		const target = file.tabs.find((t) => t.path === path);
		if (!target) return;
		if (isDirty(target)) { setConfirmClose(path); return; }
		file.close(path);
	};
	// A removed file chip comes back when another file is opened.
	const openPath = file.document?.path;
	useEffect(() => { setRemovedFile(""); }, [openPath]);
	const previewPath = file.document?.path;
	const preview = previewPath !== undefined && previewPaths.has(previewPath);
	const togglePreview = () => {
		if (!previewPath) return;
		setSelection(null);
		setPreviewPaths(previous => {
			const next = new Set(previous);
			if (next.has(previewPath)) next.delete(previewPath);
			else next.add(previewPath);
			return next;
		});
	};
	const dirty = file.document ? isDirty(file.document) : false;
	{
		// Text files only (not waves, images or diffs). Removing a chip lasts until another file or selection.
		const doc = file.document;
		const openFile = doc && doc.kind !== "wave" && doc.kind !== "image" && !doc.diffTarget ? relativeToFolder(props.folder, doc.path) : "";
		const sel = selection && openFile ? { ...selection, path: relativeToFolder(props.folder, selection.path) } : undefined;
		chatContext.current = !props.settings.contextChips ? {} : {
			file: openFile && openFile !== removedFile ? openFile : undefined,
			selection: sel && selectionKey(selection) !== removedSelection ? sel : undefined,
			unsaved: dirty,
		};
	}
	const prepareRtlExample = async () => {
		const version = generation.current;
		const folder = props.folder;
		await file.flush();
		const names = new Set((await api.tree(folder)).map(node => node.name.toLowerCase()));
		const name = freeRtlTutorialFolder(candidate => names.has(candidate.toLowerCase()));
		for (const [path, text] of Object.entries(RTL_TUTORIAL_FILES)) {
			if (version !== generation.current) throw new Error("The project changed. Start the example again in the current project.");
			await api.writeFile(folder, `${name}/${path}`, text);
		}
		if (version !== generation.current) throw new Error("The project changed. The example remains in its original folder.");
		setShown("commands", true);
		if (folded.commands) toggleFold("commands");
		const separator = folder.includes("\\") ? "\\" : "/";
		props.setFolder(`${folder.replace(/[\\/]+$/, "")}${separator}${name}`);
	};
	const openTutorialFile = async (path: string) => {
		const version = generation.current;
		if (!hasPath(await api.tree(props.folder), path)) throw new Error(`Run Simulate counter first to generate ${path}.`);
		if (version !== generation.current) throw new Error("The project changed. Open the waveform in the current project.");
		await file.open(path);
		await file.changed(path);
	};
	return <div className="work-screen" ref={root}>
		{guidesEnabled && tutorialKind && <ContextualTutorial key={tutorialKind} kind={tutorialKind} rootRef={root} onClose={() => setTutorialKind(null)} onOpenFile={openTutorialFile} onPrepareExample={prepareRtlExample} />}
		<div className="work-narrow-bar">
			<button type="button" className="btn btn-ghost" aria-label={t("Toggle project files")} aria-expanded={filesOpen && treePanel.width > 0} onClick={() => {
				if (treePanel.width === 0) {
					treePanel.resize(null);
					setFilesOpen(true);
				} else setFilesOpen((v) => !v);
			}}>
				<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
					<path d="M2 3.5h4.5l1.5 1.5H14v7.5H2z" />
				</svg>
				<span>{t("Files")}</span>
			</button>
		</div>
		<ReopenBar closed={closedPanels(shown)} onOpen={(panel) => setShown(panel, true)} />
		<div className="work-panels">
			<section id="work-files-sidebar" className={`card work-files ${filesOpen ? "work-files-open" : ""}${hasFileTree ? "" : " work-files-stacked"}`} hidden={treePanel.width === 0} style={{ "--panel-width": treePanel.width + "px" } as React.CSSProperties} aria-label={t("Project files")}>
				{shown.folder && <Closable panel="folder" onClose={() => setShown("folder", false)}><form className="work-folder-form" onSubmit={(event) => {
					event.preventDefault();
					const next = folderInput.trim();
					if (!next) return;
					void file.flush().then(() => { props.setFolder(next); if (next === props.folder) void loadTree(); }).catch(report);
				}}>
					<div className="work-folder-current" title={props.folder}>
						<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2.5 5.5h5l1.6 1.8h8.4v8.2H2.5z" /></svg>
						<span><strong>{props.folder.split(/[\\/]/).filter(Boolean).at(-1) ?? props.folder}</strong><small>{props.folder}</small></span>
					</div>
					{hasFolderBridge() && <button className="btn btn-primary work-folder-browse" type="button" onClick={() => {
					void pickFolder().then((chosen) => {
						if (!chosen) return;
						setFolderInput(chosen);
						return file.flush().then(() => { props.setFolder(chosen); if (chosen === props.folder) void loadTree(); });
					}).catch(report);
					}}>{t("Choose folder")}</button>}
					<details className="work-folder-manual"><summary>{t("Enter a folder path")}</summary><label className="field"><span className="label">{t("Path")}</span><input className="input" value={folderInput} onChange={(event) => setFolderInput(event.target.value)} /></label><button className="btn" type="submit">{t("Open path")}</button></details>
				</form></Closable>}
				{shown.commands && <><div id="work-commands-section" className={`work-project-commands${folded.commands ? " folded" : ""}`} aria-label={t("Project commands")} style={folded.commands ? undefined : { height: commandsPanel.width }}>
					<SectionHeader panel="commands" folded={!!folded.commands} onToggle={() => toggleFold("commands")} onClose={() => setShown("commands", false)}
						actions={<button type="button" className="btn btn-ghost small" title={t("Add a project command")} aria-label={t("Add a project command")} onClick={() => { setAddCmdOpen((v) => !v); setAddCmdError(""); }}>{t("+ Add")}</button>} />
					{!folded.commands && <>
					{projectCommands?.error ? (
						<p className="small tone-bad" role="alert">{projectCommands.error}</p>
					) : projectCommands && !projectCommands.exists ? (
						<div className="work-cmd-empty">
							<span className="small muted">{t("No project.json yet.")}</span>
							<button type="button" className="btn btn-primary small" onClick={() => setStarterMode("setup")}>{t("Set up this project")}</button>
							<button type="button" className="btn small" onClick={() => {
								void createProjectTemplate(props.folder).then((next) => {
									setProjectCommands(next);
									setCommandResults(initialCommandResults(next.commands.map((c) => c.name)));
									void loadTree();
								}).catch(report);
							}}>{t("Create Vivado/Vitis examples")}</button>
						</div>
					) : projectCommands && projectCommands.commands.length > 0 ? (
						<div className="work-cmd-list">
							{projectCommands.commands.map((cmd) => {
								const status = commandResults[cmd.name]?.status ?? "not_run";
								const tone = status === "pass" ? "ok" : status === "fail" ? "bad" : status === "warnings" || status === "running" ? "warn" : "";
								return <button key={cmd.name} type="button" className="btn btn-ghost work-cmd-row" data-contextual-target={cmd.name === "sim" ? "rtl-run-sim" : undefined} title={cmd.run} disabled={status === "running"} onClick={() => runProjectCmd(cmd.name, cmd.run)}>
									<span className="work-cmd-label">{cmd.label}</span>
									<span className={`pill ${tone}`}>{t(commandStatusLabel(status))}</span>
								</button>;
							})}
						</div>
					) : projectCommands ? (
						<p className="small muted">{t("No commands in project.json.")}</p>
					) : null}
					{addCmdOpen && <form className="work-cmd-form" onSubmit={(e) => {
						e.preventDefault();
						setAddCmdBusy(true);
						setAddCmdError("");
						void addProjectCommand(props.folder, {
							preset: preset || undefined,
							name: addCmdName,
							run: addCmdRun,
							label: addCmdLabel || undefined,
							seconds: Number(addCmdSeconds) || 600,
							agentTool: addCmdAgentTool,
						}).then((next) => {
							setProjectCommands(next);
							setCommandResults(initialCommandResults(next.commands.map((c) => c.name)));
							setAddCmdOpen(false);
							setPreset("");
							setAddCmdName("");
							setAddCmdRun("");
							setAddCmdLabel("");
							setAddCmdSeconds("600");
							setAddCmdAgentTool(false);
							void loadTree();
						}).catch((err: unknown) => setAddCmdError(err instanceof Error ? err.message : String(err))).finally(() => setAddCmdBusy(false));
					}}>
						<select aria-label={t("Command preset")} className="input" value={preset} onChange={e=>{
							setPreset(e.target.value);
							const p = projectCommands?.templates?.find(p=>p.name===e.target.value);
							if (p) { setAddCmdName(p.name); setAddCmdRun(p.run); setAddCmdLabel(p.label); }
						}}><option value="">{t("Custom command")}</option>{projectCommands?.templates?.map(p=><option key={p.name} value={p.name}>{t(p.label)}</option>)}</select>
						<input className="input mono small" placeholder={t("name (e.g. sim)")} required value={addCmdName} onChange={(e) => setAddCmdName(e.target.value)} />
						<input className="input mono small" placeholder={t("shell command")} required value={addCmdRun} onChange={(e) => setAddCmdRun(e.target.value)} />
						<div className="work-cmd-form-row">
							<input className="input small" placeholder={t("label")} value={addCmdLabel} onChange={(e) => setAddCmdLabel(e.target.value)} />
							<input className="input mono small" type="number" min={1} max={7200} value={addCmdSeconds} onChange={(e) => setAddCmdSeconds(e.target.value)} title={t("Timeout seconds")} />
						</div>
						<label className="check small"><input type="checkbox" checked={addCmdAgentTool} onChange={(e) => setAddCmdAgentTool(e.target.checked)} />{t("Agent tool")}</label>
						{addCmdError && <div className="small tone-bad" role="alert">{addCmdError}</div>}
						<div className="work-actions">
							<button type="submit" className="btn btn-primary small" disabled={addCmdBusy}>{t("Save")}</button>
							<button type="button" className="btn btn-ghost small" disabled={addCmdBusy} onClick={() => setAddCmdOpen(false)}>{t("Cancel")}</button>
						</div>
					</form>}
					</>}
				</div>
				<Separator {...commandsPanel} controls="work-commands-section" folded={!!folded.commands} onUnfold={() => toggleFold("commands")} /></>}
				{shown.search && <Closable panel="search" onClose={() => setShown("search", false)}>
					<SearchBox folder={props.folder} inputRef={searchInput} onOpenFile={(p, line) => openAtLine(p, line)} onError={report} />
				</Closable>}
				{shown.files && <SectionHeader panel="files" folded={!!folded.files} onToggle={() => toggleFold("files")} onClose={() => setShown("files", false)} />}
				{hasFileTree && <div className="work-tree" data-contextual-target="network-files">{treeError ? <p className="tone-bad">{treeError}</p> : loadingTree && !tree.length ? <p className="muted">{t("Loading…")}</p> : <FileMenu folder={props.folder} refresh={loadTree} report={report}
					onCreated={(path) => { void file.open(path); }} beforeChange={file.flush} onMoved={moveTabs}>
					{!tree.length ? <p className="muted">{t("This folder has no files yet. Right-click to add one.")}</p> : <Tree nodes={tree} selected={file.document?.path} modified={state.files} open={(path) => { void file.open(path); }} sticky={props.settings.stickyFolders} />}
				</FileMenu>}</div>}
				{gitStatus?.repo && shown.changes && <>{hasFileTree && <Separator {...changesPanel} controls="work-changes-section" folded={!!folded.changes} onUnfold={() => toggleFold("changes")} />}<div id="work-changes-section" className={`work-changes${folded.changes ? " folded" : ""}`} aria-label={t("Changes")} style={folded.changes ? undefined : { height: changesPanel.width }}>
					<SectionHeader panel="changes" folded={!!folded.changes} onToggle={() => toggleFold("changes")} onClose={() => setShown("changes", false)}
						actions={<><span className="pill">{gitStatus.branch}</span><button type="button" className="btn btn-ghost small" onClick={() => void loadGitStatus()}>{t("Refresh")}</button></>} />
					{folded.changes ? null : gitStatus.files.length === 0
						? <span className="small muted">{t("Working tree clean.")}</span>
						: <div className="work-changes-list mono small">
							{gitStatus.files.map((item) => (
								<button key={item.path} type="button" className="btn btn-ghost work-changes-row" title={item.path} onClick={() => void file.openDiff(item.path)}>
									<span className={`work-changes-kind ${item.kind === "D" ? "tone-bad" : item.kind === "A" || item.kind === "?" ? "tone-ok" : "tone-warn"}`}>{item.kind}</span>
									<span className="work-changes-path">{item.path}</span>
									<span className="muted">+{item.added} −{item.removed}</span>
								</button>
							))}
						</div>}
				</div>{!hasFileTree && <Separator {...changesPanel} followsPanel controls="work-changes-section" folded={!!folded.changes} onUnfold={() => toggleFold("changes")} />}</>}
				{shown.repoMap && <>{hasFileTree && <Separator {...repoMapPanel} controls="work-repo-map-section" folded={!!folded.repoMap} onUnfold={() => toggleFold("repoMap")} />}<div id="work-repo-map-section" className={`work-repo-map${folded.repoMap ? " folded" : ""}`} aria-label={t("Repo map")} style={folded.repoMap ? undefined : { height: repoMapPanel.width }}>
					<SectionHeader panel="repoMap" folded={!!folded.repoMap} onToggle={() => toggleFold("repoMap")} onClose={() => setShown("repoMap", false)}
						actions={<button type="button" className="btn btn-ghost small" disabled={repoMapBusy} onClick={() => void loadRepoMap()}>{repoMapBusy ? t("Building…") : repoMap ? t("Refresh") : t("Build")}</button>} />
					{!folded.repoMap && repoMapError && <p className="small tone-bad">{repoMapError}</p>}
					{!folded.repoMap && repoMap && <div className="work-repo-map-list mono small">
						<RepoMapTree entries={repoMap.entries} open={(path) => { void file.open(path); }} />
						{repoMap.totalFiles > repoMap.shownFiles && <div className="muted">… {repoMap.totalFiles - repoMap.shownFiles} more files</div>}
					</div>}
				</div>{!hasFileTree && <Separator {...repoMapPanel} followsPanel controls="work-repo-map-section" folded={!!folded.repoMap} onUnfold={() => toggleFold("repoMap")} />}</>}
				<div className="small muted work-padding">{t("M marks files the agent changed.")}</div>
			</section>
			<div className="work-tree-sep"><Separator {...treePanel} controls="work-files-sidebar" /></div>
			<section className="card work-code" aria-label={t("Code and results")}>
				{(file.tabs.length > 0 || newFileProposals.length > 0) && <div className="work-tabs" role="tablist" aria-label={t("Open files")}>
					{file.tabs.map((tabDoc) => {
						const rawName = tabDoc.diffTarget ?? tabDoc.path;
						const name = (tabDoc.kind === "diff" ? "Diff: " : "") + (rawName.split("/").at(-1) ?? rawName);
						const activeTab = tabDoc.path === file.active && !viewing;
						const tabDirty = isDirty(tabDoc);
						const hasDiff = pendingDiffPaths.has(tabDoc.path);
						return <div key={tabDoc.path} className={`work-tab ${activeTab ? "work-tab-active" : ""}`}>
							<button type="button" role="tab" aria-selected={activeTab} className="btn btn-ghost work-tab-btn" title={tabDoc.path} onClick={() => { setViewProposal(null); file.activate(tabDoc.path); }}>
								{tabDirty && <span className="work-tab-dot" aria-label={t("Unsaved")} title={t("Unsaved")} />}
								<span>{name}</span>
								{hasDiff && <span className="pill tint work-tab-badge">{t("AI diff")}</span>}
							</button>
							<button type="button" className="btn btn-ghost work-tab-close" aria-label={`Close ${name}`} onClick={() => requestCloseTab(tabDoc.path)}>×</button>
						</div>;
					})}
					{newFileProposals.map((p) => <div key={p.id} className={`work-tab ${viewing?.id === p.id ? "work-tab-active" : ""}`}>
						<button type="button" role="tab" aria-selected={viewing?.id === p.id} className="btn btn-ghost work-tab-btn work-proposal-tab" title={p.path} onClick={() => setViewProposal(p.path)}>
							<span>{p.path.split("/").at(-1)}</span><span className="pill tint work-tab-badge">{t("New")}</span>
						</button>
					</div>)}
				</div>}
				{confirmClose && <div className="work-notice" role="alert">
					<span>{t("Save changes to")} <span className="mono">{confirmClose.split("/").at(-1)}</span> {t("before closing?")}</span>
					<div className="work-actions">
						<button type="button" className="btn btn-primary" onClick={() => {
							const target = confirmClose;
							setConfirmClose(null);
							void file.save(target).then(() => file.close(target)).catch(report);
						}}>{t("Save")}</button>
						<button type="button" className="btn" onClick={() => {
							const target = confirmClose;
							setConfirmClose(null);
							file.close(target);
						}}>{t("Discard")}</button>
						<button type="button" className="btn btn-ghost" onClick={() => setConfirmClose(null)}>{t("Cancel")}</button>
					</div>
				</div>}
				{activeEdit && <section className={`work-proposal ${viewing ? "work-proposal-full" : ""}`} aria-label={t("Agent change")}>
					<div className="work-result-heading">
						<span>{t(activeEdit.isNew ? "New file" : "Proposed change to")} <span className="mono">{activeEdit.path}</span></span>
						<div className="work-actions">
							<button type="button" className="btn btn-primary" disabled={resolving} onClick={() => void resolve(activeEdit, true)}>{t("Accept")}</button>
							<button type="button" className="btn" disabled={resolving} onClick={() => void resolve(activeEdit, false)}>{t("Reject")}</button>
						</div>
					</div>
					<div className="work-diff mono">{activeEdit.diff.map((line, index) =>
						<div key={index} className={`work-diff-line ${line.kind}`}>
							<span>{line.kind === "add" ? "+" : line.kind === "del" ? "−" : ""}</span>
							<span className="muted">{line.line}</span><span>{line.text || " "}</span>
						</div>)}</div>
				</section>}
				<div className="work-code-body">
					{viewing ? null : tryBothId ? <TryBothView id={tryBothId} onError={report} onDone={(kept) => {
						setTryBothId(null);
						if (kept) { void loadTree(); void loadGitStatus(); }
					}} /> : file.document ? file.document.kind === "wave"
						? <WaveView key={props.folder + file.document.path + (file.document.revision ?? 0)} folder={props.folder} path={file.document.path} focus={file.document.focus} gtkwaveButton={props.settings.gtkwaveButton} />
						: file.document.kind === "netResult"
						? <SavedRunView key={props.folder + file.document.path + (file.document.revision ?? 0)} folder={props.folder} path={file.document.path} text={file.document.text} wiresharkButton={props.settings.wiresharkButton} />
						: file.document.kind === "image"
						? <ImagePreview folder={props.folder} path={file.document.path} revision={file.document.revision ?? 0} onReload={() => void file.reload()} />
						: file.document.kind === "diff"
							? <><div className="work-edit-heading"><span className="work-path">{t("Diff")} {file.document.diffTarget ?? file.document.path}</span><span className="pill">{t("Read-only")}</span></div>
								<div className="work-git-diff mono">{file.document.text ? parseUnifiedDiff(file.document.text).map((line, index) => (
									<div key={index} className={`work-diff-line ${line.kind}`}>
										<span>{line.kind === "add" ? "+" : line.kind === "del" ? "−" : ""}</span>
										<span className="muted" />
										<span>{line.text || " "}</span>
									</div>
								)) : <p className="muted work-padding">{t("No diff against HEAD.")}</p>}</div></>
						: <><div className="work-edit-heading"><span className="work-path">{t("Editing")} {file.document.path}</span>
							<MarkdownPreviewToggle path={file.document.path} preview={preview} onToggle={togglePreview} />
							<span className={`pill ${dirty ? "warn" : ""}`}>{dirty ? t("Unsaved") : t("Saved")}</span><span className="small muted work-save-hint">{t("Saves on its own. Ctrl+S saves now.")}</span><button type="button" className="btn small" disabled={!selection || selection.path !== file.document.path} onClick={() => {
							if (!selection) return;
							const rel = { ...selection, path: relativeToFolder(props.folder, selection.path) };
							setMessage((prev) => appendSelectionDraft(prev, rel, dirty));
							setShown("chat", true);
							setTimeout(() => messageInput.current?.focus(), 0);
						}}>{t("Ask about selection")}</button></div>
					{file.document.conflict && <div className="work-notice">{t("The agent changed this file.")}<button className="btn" type="button" onClick={() => void file.reload()}>{t("Reload")}</button></div>}
					{preview ? <Markdown className="work-markdown-preview" text={file.document.text} /> :
					<Editor path={file.document.path} text={file.document.text} jump={jump?.path === file.document.path ? jump : null} onChange={file.edit} onSave={() => void file.save().catch(report)} onSelectionChange={setSelection} />}</> : <div className="work-padding work-actions"><p className="muted">{t("Open a file from the list.")}</p><button type="button" className="btn small" onClick={() => setStarterMode("new-project")}>{t("New project")}</button></div>}
				</div>
				{shown.terminal && bottomOpen && <Separator {...bottomPanel} />}
				{shown.terminal && <BottomPanel
					onClose={() => setShown("terminal", false)}
					maximized={bottomPanel.width >= 2000}
					onMaximize={() => { setBottomOpen(true); bottomPanel.resize(bottomPanel.width >= 2000 ? null : 10000); }}
					folder={props.folder}
					height={bottomPanel.width}
					open={bottomOpen}
					tab={bottomTab}
					items={state.items}
					output={state.output}
					commandTools={projectCommands?.agentTools}
					externalRun={externalRun}
					onCommandEvent={handleCommandEvent}
					onSendToAgent={(quoted) => {
						setMessage((prev) => prev.trim() ? `${prev}\n${quoted}` : quoted);
						setTimeout(() => messageInput.current?.focus(), 0);
					}}
					onSelectTab={(next) => {
						if (bottomOpen && bottomTab === next) setBottomOpen(false);
						else { setBottomTab(next); setBottomOpen(true); }
					}}
					onOpenFile={(p, line) => openAtLine(p, line)}
					onError={report}
				/>}
			</section>
			{shown.chat && <Separator {...chatPanel} controls="work-chat-sidebar" />}
			{shown.chat && <section id="work-chat-sidebar" className="card work-conversation" hidden={chatPanel.width === 0} aria-label={t("Conversation")} style={{ "--panel-width": chatPanel.width + "px" } as React.CSSProperties}>
				<div className="section-header work-conversation-head">
					<span className="section-title">{t("Agent chat")}</span>
					{guidesEnabled && <select className="input work-tutorial-picker" aria-label={t("Tutorials")} value="" onChange={(event) => {
						const kind = event.target.value;
						if (kind !== "network" && kind !== "rtl") return;
						setShown("files", true);
						setShown("terminal", true);
						if (folded.files) toggleFold("files");
						setFilesOpen(true);
						setBottomOpen(true);
						setBottomTab("Terminal");
						setTutorialKind(kind);
					}}><option value="">{t("Tutorials")}</option><option value="network">{t("Network and Wireshark")}</option><option value="rtl">{t("RTL waveforms")}</option></select>}
					<PanelClose panel="chat" onClose={() => setShown("chat", false)} />
				</div>
				{shown.session && <Closable panel="session" onClose={() => setShown("session", false)}>
				<SessionPicker
					sessions={active && !choices.some((row) => row.id === active.id) ? [active, ...choices] : choices}
					activeId={active?.id}
					onOpen={() => { void list().catch(report); }}
					onSelect={(id) => void select(id)}
					onContinue={(row) => void continueFrom(row)}
					onRename={(row) => void manageRow("rename", row)}
					onDelete={(row) => void manageRow("delete", row)}
				/>
				</Closable>}
				{active && (active.agent !== props.agent || Boolean(active.factory) !== Boolean(props.factory) || active.server !== props.server || Boolean(state.usage?.model && state.usage.server && state.usage.server !== active.server)) && <div className="small muted">{t("Session uses")} {sessionIdentity(active)} · {state.usage?.server ?? active.server}{state.usage?.model ? ` (${state.usage.model})` : ""}</div>}
				{shown.figures && <Closable panel="figures" onClose={() => setShown("figures", false)}>
				<dl className="live-figures">{cells.map((cell) => <div key={cell.label} title={cell.title}><dt>{t(cell.label)}</dt><dd className={cell.warn ? "tone-warn" : undefined}>{cell.value}</dd></div>)}</dl>
				{suggestedDraft && !draftAccepted && server && <div className="small muted" style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 4 }}>
					<span>Suggested draft: <code>{suggestedDraft}</code></span>
					<button type="button" className="btn" onClick={() => {
						void fetch(`/api/servers/${encodeURIComponent(server.id)}/draft-model`, {
							method: "POST",
							headers: { "content-type": "application/json" },
							body: JSON.stringify({ draftModel: suggestedDraft }),
						}).then((r) => { if (r.ok) setDraftAccepted(true); }).catch(report);
					}}>{t("Accept")}</button>
				</div>}
				</Closable>}
				{shown.status && <div className="work-heading">
					<span className={`pill ${state.status === "working" ? "warn" : state.status === "waiting" ? "tint" : ""}`}>{state.status === "working" ? t("Working") : state.status === "waiting" ? t("Waiting for you") : t("Idle")}</span>
					<button type="button" className="btn" disabled={state.status !== "idle" || !session.current || compacting} onClick={() => {
						if (!session.current) return;
						setCompacting(true);
						void compactSession(session.current).catch(report).finally(() => setCompacting(false));
					}}>{t("Compact")}</button>
					<label className="check work-ask"><input type="checkbox" checked={askFirst} disabled={yolo || changingYolo} onChange={(event) => {
						const next = event.target.checked;
						setAskFirst(next);
						if (session.current) void api.setAskFirst(session.current, next).catch(report);
					}} />{t("Ask before edits and shell commands")}</label>
					<label className={`check work-yolo${yolo ? " work-yolo-on" : ""}`} title={t("Automatically approve edits, commands, and tool permissions, including cloud previews. Agent questions still need an answer.")}>
						<input type="checkbox" checked={yolo} disabled={opening || sending || changingYolo} onChange={async (event) => {
							const next = event.target.checked;
							const id = session.current;
							if (!id) { setYolo(next); return; }
							const version = generation.current;
							setChangingYolo(true);
							try {
								await api.setYolo(id, next);
								if (version === generation.current) setYolo(next);
							} catch (error) { if (version === generation.current) report(error); }
							finally { if (version === generation.current) setChangingYolo(false); }
						}} />{t("YOLO · auto-approve")}
					</label>
					{gitStatus?.repo && !active && <label className="check small"><input type="checkbox" checked={workOnBranch} onChange={(event) => setWorkOnBranch(event.target.checked)} />{t("Work on a branch")}</label>}
					<EffortSelect value={effort} onChange={(next) => { setEffort(next); if (session.current) void setSessionEffort(session.current, next).catch(report); }} />
						<div className="work-mode-switch" role="group" aria-label={t("Session mode")}>
						<button type="button" className={`btn ${mode === "act" ? "btn-primary" : ""}`} aria-pressed={mode === "act"} onClick={() => {
							setMode("act");
							if (session.current) void setSessionMode(session.current, "act").catch(report);
						}}>{t("Act")}</button>
						<button type="button" className={`btn ${mode === "plan" ? "btn-primary" : ""}`} aria-pressed={mode === "plan"} onClick={() => {
							setMode("plan");
							if (session.current) void setSessionMode(session.current, "plan").catch(report);
						}}>{t("Plan")}</button>
					</div>
					<PanelClose panel="status" onClose={() => setShown("status", false)} />
				</div>}
				<div className="work-feed" ref={feed} onScroll={() => { const node = feed.current; if (node) pinned.current = node.scrollHeight - node.scrollTop - node.clientHeight < 28; }}>
					{!state.items.some((item) => item.type !== "proposal") && <p className="muted">{t("Start a session. Type what you want this agent to do in the box below.")}</p>}
					{(() => {
						let userTurn = 0;
						let currentTask = "";
						let lastAgentIndex = -1;
						for (let i = state.items.length - 1; i >= 0; i--) {
							if (state.items[i]!.type === "agent") { lastAgentIndex = i; break; }
						}
						return state.items.map((item, index) => {
							if (item.type === "user") currentTask = item.text;
							const turn = item.type === "user" ? ++userTurn : undefined;
							const showPlanActions = item.type === "agent" && mode === "plan" && state.status === "idle" && index === lastAgentIndex && Boolean(item.plan);
							return <Feed
								renderMarkdown={props.settings.renderMarkdown}
								showThinking={props.settings.showThinking}
								folder={props.folder}
								wiresharkButton={props.settings.wiresharkButton}
								taskText={currentTask}
								commandProposal={item.type === "step" ? pendingCommandFor(state.items, item.id) : undefined}
								resolvingCommand={resolving || changingYolo}
								onResolveCommand={resolve}
								item={item}
								key={`${item.type}:${item.id}`}
								waiting={state.status === "waiting"}
								idle={state.status === "idle"}
								turn={turn}
								loadCheckpoints={session.current ? () => listCheckpoints(session.current!) : undefined}
								previewRestore={session.current ? (targetTurn: number) => previewRestore(session.current!, targetTurn) : undefined}
								onRestore={session.current ? async (targetTurn: number, target: RestoreTarget, overwriteConflicts?: string[]) => {
									const id = session.current;
									if (!id) return;
									await restoreCheckpoint(id, targetTurn, target, overwriteConflicts);
									if (target === "chat" || target === "both") {
										const version = generation.current;
										close.current?.();
										dispatch({ type: "reset" });
										close.current = listen<SessionEvent>(sessionEventsUrl(id), (event) => { if (version === generation.current) receive(event); });
									}
									if (target === "files" || target === "both") void loadTree();
								} : undefined}
								showPlanActions={showPlanActions}
								onApprovePlan={async () => {
									await approvePlan(async (nextMode) => {
										setMode(nextMode);
										if (session.current) await setSessionMode(session.current, nextMode);
									}, send);
								}}
								onRevisePlan={() => { messageInput.current?.focus(); }}
								onOpenFile={(p) => openAtLine(p)}
								onProposeSkill={session.current ? (walkthroughId, t) => proposeSessionSkill(session.current!, walkthroughId, t) : undefined}
								onSaveLearnedSkill={async (draft) => { await saveSessionLearnedSkill(active?.agent ?? props.agent, draft); }}
								onAddToNotes={props.settings.chatExtras ? (text) => setNotesSource(text) : undefined}
								onSendToFactory={factoryOffered ? (itemId) => {
									const draft = handoffDraft(state.items, itemId);
									if (draft && session.current) setHandoffReview({ source: session.current, sourceTitle: active?.title ?? "", folder: props.folder, turnId: itemId, ...draft });
								} : undefined}
								onSendToAgent={returnOffered ? (itemId) => {
									const draft = factoryResultDraft(state.items, itemId, t("Review the Factory result and explain any remaining checks."));
									if (draft && origin && session.current) setHandoffReview({ source: session.current, sourceTitle: active?.title ?? "", folder: props.folder, turnId: itemId, destination: { session: origin.session, title: origin.title }, ...draft });
								} : undefined}
								answer={async (id, text) => { if (session.current) await api.answerSession(session.current, id, text); }}
							/>;
						});
					})()}
					{state.status === "working" && <div role="status" className="work-live">{t("Agent is working…")}{props.settings.showThinking && state.stream.trim() && <details className="work-thinking"><summary>{t("Thinking")}</summary><div className="work-live-text">{state.stream.slice(-600)}</div></details>}</div>}
				</div>
				<div className="work-compose" data-contextual-target="network-chat">
					{!props.model && <p className="tone-bad small" role="status">{t("Load a model in LM Studio, then use Settings → Scan LM Studio models.")}</p>}
					{handoff && <div className="small muted work-handoff" role="status">
						<span title={t("Findings are sent as context with your first message. The Factory checks them; only the task you send decides what runs.")}>{t(handoff.destination ? "Result from FPGA Factory:" : "Plan from FPGA Agent:")} {handoff.sourceTitle || handoff.source}</span>
						<button type="button" className="btn btn-ghost small" aria-label={t("Remove plan context")} onClick={() => setHandoff(null)}>×</button>
					</div>}
					<ContextChips
					file={chatContext.current.file}
					selection={chatContext.current.selection}
					sessions={props.settings.chatExtras ? sessionChips : []}
					availableSessions={props.settings.chatExtras ? choices : []}
					onOpenSessions={props.settings.chatExtras ? () => { void list().catch(report); } : undefined}
					onAddSession={props.settings.chatExtras ? (row) => setSessionChips((prev) => prev.some((s) => s.id === row.id) ? prev : [...prev, row]) : undefined}
					onRemoveSession={props.settings.chatExtras ? (id) => setSessionChips((prev) => prev.filter((s) => s.id !== id)) : undefined}
					onRemoveFile={() => setRemovedFile(chatContext.current.file ?? "")}
					onRemoveSelection={() => setRemovedSelection(selectionKey(selection))}
				/>					<form className="work-message" onSubmit={(event) => { event.preventDefault(); void send(message); }}><textarea ref={messageInput} rows={2} aria-label={t("Message to agent")} placeholder={t("Tell the agent what to do")} className="input" value={message} onChange={(event) => setMessage(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void send(message); } }} /><div className="work-actions"><button className="btn btn-primary" type="submit" disabled={!message.trim() || sending || opening}>{t("Send")}</button>{props.settings.tryOnBoth && canTryOnBoth(props.config.servers) && <button type="button" className="btn" disabled={!message.trim() || sending || opening || tryBusy} onClick={() => {
						setTryServers(defaultTryServers(props.config.servers, props.server));
						setTryPickerOpen((v) => !v);
					}}>{t("Try on both")}</button>}<button className="btn btn-danger" type="button" disabled={state.status === "idle"} onClick={() => { if (session.current) void api.stopSession(session.current).catch(report); }}>{t("Stop")}</button><button type="button" className="btn btn-ghost small" disabled={!state.items.some((i) => i.type === "user" || i.type === "agent")} onClick={() => setNotesSource(buildChatNotesSource(state.items, state.files))}>{t("Save chat to notes")}</button>{message && <button type="button" className="btn btn-ghost work-clear-draft" aria-label={t("Clear message")} title={t("Clear message (for example text sent from the terminal)")} onClick={() => { setMessage(""); messageInput.current?.focus(); }}>{t("× Clear")}</button>}</div></form>
					{tryPickerOpen && canTryOnBoth(props.config.servers) && <div className="work-try-picker">
						<select className="input small" aria-label="Server A" value={tryServers[0]} onChange={(e) => setTryServers([e.target.value, tryServers[1]])}>
							{props.config.servers.map((s) => <option key={s.id} value={s.id}>{s.id} ({s.model})</option>)}
						</select>
						<select className="input small" aria-label="Server B" value={tryServers[1]} onChange={(e) => setTryServers([tryServers[0], e.target.value])}>
							{props.config.servers.map((s) => <option key={s.id} value={s.id}>{s.id} ({s.model})</option>)}
						</select>
						<button type="button" className="btn btn-primary small" disabled={!message.trim() || tryBusy} onClick={() => {
							setTryBusy(true);
							void startTryBoth({
								agent: props.agent,
								folder: props.folder,
								serverA: tryServers[0],
								serverB: tryServers[1],
								text: message.trim(),
							}).then((res) => {
								setTryBothId(res.id);
								setTryPickerOpen(false);
							}).catch(report).finally(() => setTryBusy(false));
						}}>Run both</button>
						<button type="button" className="btn btn-ghost small" onClick={() => setTryPickerOpen(false)}>{t("Cancel")}</button>
					</div>}
				</div>
			</section>}
		</div>
		{handoffReview && <HandoffDialog
			returning={Boolean(handoffReview.destination)}
			task={handoffReview.task}
			findings={handoffReview.findings}
			onClose={() => setHandoffReview(null)}
			onOpen={(draft) => {
				const reviewed = handoffFor({ ...handoffReview, ...draft }, { source: session.current, folder: currentFolder.current, factory: active?.factory ?? Boolean(props.factory) });
				setHandoffReview(null);
				if (!reviewed || !props.chooseAgent) return;
				const choose = props.chooseAgent;
				// REL3-A6/J3: the revisions the Agent read, recorded without reading again; the Factory uses the findings only if all are unchanged.
				const flat = (nodes: TreeNode[]): string[] => nodes.flatMap((node) => node.children ? flat(node.children) : [node.path]);
				const observed = observeHandoff(reviewed, flat(tree));
				pendingHandoff.current = observed;
				choose(observed.destination ? "fpga" : FACTORY_CHOICE);
			}}
		/>}
		{notesSource !== null && <NotesDialog
			folder={props.folder}
			server={active?.server ?? props.server}
			source={notesSource}
			limit={props.settings.notesLimit}
			onRaiseLimit={(next) => props.onChangeSettings?.({ notesLimit: next })}
			onClose={() => setNotesSource(null)}
			onSaved={() => { void loadTree(); }}
		/>}
		{starterMode && <StarterDialog
			mode={starterMode}
			initialFolder={props.folder}
			onClose={() => setStarterMode(null)}
			onApplied={(target) => {
				if (target !== props.folder) {
					setFolderInput(target);
					props.setFolder(target);
				} else {
					void loadTree();
					void loadProjectCommands();
				}
			}}
		/>}
	</div>;
}
