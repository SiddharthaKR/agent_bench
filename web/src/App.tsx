import { t, japanese, localizedView } from "./i18n.ts";
import { AgentsScreen } from "./agents/AgentsScreen.tsx";
import { useCallback, useEffect, useState } from "react";
import type { AppConfig } from "../../src/shared/api.ts";
import { api } from "./api.ts";
import { WorkScreen } from "./work/WorkScreen.tsx";
import { WorkflowsScreen } from "./workflows/WorkflowsScreen.tsx";
import { TraceScreen } from "./trace/TraceScreen.tsx";
import { getEvalPlugin } from "./eval-plugin.ts";
import { pickAgent, sessionChoice, workChoices } from "./agent-choice.ts";
import { pickModel } from "./model-choice.ts";
import { ModelInfo } from "./ModelInfo.tsx";
import { CalculatorsScreen } from "./calc/CalculatorsScreen.tsx";
import { GuideTour } from "./guide/GuideTour.tsx";
import { HelpScreen } from "./guide/HelpScreen.tsx";
import { ShowVerificationCards } from "./fpga/VerificationCard.tsx";
import { SettingsMenu, useSettings, type Settings } from "./settings.tsx";
import { TOUR_KEY, shouldShowTour } from "./guide/steps.ts";
import { initialView, type View } from "./navigation.ts";

/** What every screen is given: the configuration and the user's current choices. */
export interface ScreenProps {
	config: AppConfig;
	/** Agent folder name. */
	agent: string;
	/** REL3-F: the FPGA Factory choice (agent is then the real fpga agent). */
	factory?: boolean;
	/** Key of the model server in config.json. */
	server: string;
	/** Exact model selected from the server's live /v1/models response. */
	model: string;
	/** Absolute path of the project folder. */
	folder: string;
	setFolder: (folder: string) => void;
	/** REL3-J: switch the Work agent choice, as the top bar's selector does. */
	chooseAgent?: (choice: string) => void;
	/** The user's choices from the gear menu. */
	settings: Settings;
	onChangeSettings?: (patch: Partial<Settings>) => void;
}

function stored(key: string, fallback: string): string {
	try {
		return localStorage.getItem(key) ?? fallback;
	} catch {
		return fallback;
	}
}

function store(key: string, value: string) {
	try {
		localStorage.setItem(key, value);
	} catch {
		// Private windows may refuse storage; the choice then lasts for this visit only.
	}
}

const views = [
	{ id: "work", label: "Work", icon: "M3 5h18v14H3z M9 5v14 M16 5v14" },
	{ id: "workflows", label: "Workflows", icon: "M3 3h6v6H3z M15 15h6v6h-6z M6 9v7h9" },
	{ id: "trace", label: "Trace", icon: "M2 12h5l3-8 4 16 3-8h5" },
	{ id: "agents", label: "Agents", icon: "M4 7h16v13H4z M12 3v4 M8 12h1 M15 12h1 M9 16h6" },
	{ id: "evals", label: "Evals", icon: "M4 3v17h17 M8 16v-4 M13 16V7 M18 16v-7" },
	{ id: "calc", label: "Calculators", icon: "M5 3h14v18H5z M8 7h8 M8 11h2 M12 11h2 M16 11h0 M8 15h2 M12 15h2 M16 15h0 M8 18h2 M12 18h2 M16 18h0" },
] as const;

export function App() {
	const evalPlugin = getEvalPlugin();
	const [config, setConfig] = useState<AppConfig | null>(null);
	const [error, setError] = useState("");
	const [lab, setLab] = useState(() => stored("ab.lab", "true") !== "false");
	const [view, setView] = useState<View>(() => localizedView(initialView(stored("ab.view", "work"), lab, evalPlugin !== null)) as View);
	const { settings, change: changeSettings } = useSettings();
	const dark = settings.theme === "dark";
	const [agent, setAgent] = useState(() => stored("ab.agent", ""));
	const [server, setServer] = useState(() => stored("ab.server", ""));
	const [modelByServer, setModelByServer] = useState<Record<string, string>>({});
	const [discoveredModels, setDiscoveredModels] = useState<string[]>([]);
	const [discoveredServer, setDiscoveredServer] = useState("");
	const [discoveredContexts, setDiscoveredContexts] = useState<Record<string, number>>({});
	const [modelsLoading, setModelsLoading] = useState(false);
	const [modelScan, setModelScan] = useState(0);
	const [folder, setFolderState] = useState(() => stored("ab.folder", ""));
	// Stable: Work reloads its files, chat and commands whenever this function changes.
	const setFolder = useCallback((next: string) => {
		setFolderState(next);
		store("ab.folder", next);
	}, []);

	const [traceSessionId, setTraceSessionId] = useState("");
	const [traceRunId, setTraceRunId] = useState("");
	// The first-use tour opens until it is finished or skipped; the Guide button opens it again.
	const [tour, setTour] = useState(() => shouldShowTour(stored(TOUR_KEY, "") || null));
	const closeTour = useCallback(() => { setTour(false); store(TOUR_KEY, "done"); }, []);
	const reloadConfig = () => api.config().then((next) => { setConfig(next); setError(""); }, (e: Error) => setError(e.message));

	useEffect(() => {
		api.config().then((next) => { setConfig(next); setError(""); }, (e: Error) => setError(e.message));
	}, []);

	useEffect(() => {
		document.documentElement.dataset.theme = dark ? "dark" : "light";
	}, [dark]);

	// Guides show only if the setup allows them (AGENT_BENCH_GUIDES) and the user has them on.
	const guidesOn = !japanese && config?.guides !== false && settings.guides;
	const connected = config !== null && !error;
	const available = config ?? { agents: [], servers: [], defaultFolder: "" };

	const agentId = pickAgent(available.agents, agent);
	const serverId = available.servers.some((s) => s.id === server) ? server : (available.servers[0]?.id ?? "");
	const projectFolder = folder || available.defaultFolder;
	const projectName = projectFolder.split(/[\\/]/).filter(Boolean).at(-1) ?? projectFolder;

	useEffect(() => {
		document.title = projectName ? `Agent Bench — ${projectName}` : "Agent Bench";
	}, [projectName]);

	const current = available.servers.find((s) => s.id === serverId);
	const liveModels = discoveredServer === serverId ? discoveredModels : [];
	const selectedModel = pickModel({
		chosen: modelByServer[serverId],
		configured: current?.model,
		live: liveModels,
		listed: discoveredServer === serverId,
		isLmStudio: Boolean(current?.isLmStudio),
	});
	useEffect(() => {
		if (!serverId || !current?.isLmStudio) { setDiscoveredServer(serverId); setDiscoveredContexts({}); setDiscoveredModels(current?.model ? [current.model] : []); setModelsLoading(false); return; }
		let active = true;
		setModelsLoading(true);
		api.serverModels(serverId).then(({ models, reachable, contexts }) => {
			if (active) {
				const next = reachable ? models : (current.model ? [current.model] : []);
				setDiscoveredServer(serverId);
				setDiscoveredModels(next);
				setDiscoveredContexts(contexts ?? {});
				const remembered = stored(`ab.model.${serverId}`, "");
				if (remembered && next.includes(remembered)) setModelByServer((old) => ({ ...old, [serverId]: remembered }));
			}
		}, () => { if (active) { setDiscoveredServer(serverId); setDiscoveredContexts({}); setDiscoveredModels(current.model ? [current.model] : []); } })
			.finally(() => { if (active) setModelsLoading(false); });
		return () => { active = false; };
	}, [serverId, current?.model, current?.isLmStudio, modelScan]);
	const props: ScreenProps = {
		config: available,
		...sessionChoice(agentId),
		server: serverId,
		model: selectedModel,
		folder: projectFolder,
		settings,
		setFolder,
		chooseAgent: (choice) => { setAgent(choice); store("ab.agent", choice); },
	};
	const go = useCallback((next: View) => {
		setView(localizedView(next) as View);
		store("ab.view", next);
	}, []);
	useEffect(() => {
		const openTrace = (event: Event) => {
			const id = (event as CustomEvent<unknown>).detail;
			if (typeof id !== "string" || !id) return;
			setTraceSessionId("");
			setTraceRunId(id);
			go("trace");
		};
		window.addEventListener("agent-bench:open-trace", openTrace);
		return () => window.removeEventListener("agent-bench:open-trace", openTrace);
	}, [go]);
	useEffect(() => {
		const showSource = () => go("work");
		window.addEventListener("agent-bench:open-source", showSource);
		return () => window.removeEventListener("agent-bench:open-source", showSource);
	}, [go]);
	useEffect(() => {
		const openWorkflow = (event: Event) => {
			const id = (event as CustomEvent<unknown>).detail;
			if (typeof id !== "string" || !id) return;
			go("workflows");
		};
		window.addEventListener("agent-bench:open-workflow", openWorkflow);
		return () => window.removeEventListener("agent-bench:open-workflow", openWorkflow);
	}, [go]);

	return (
		<div className="shell">
			<header className="topbar">
				<div className="brand">Agent Bench</div>
				<span className="project-name" title={projectFolder}>{projectFolder.split(/[\\/]/).filter(Boolean).at(-1) ?? projectFolder}</span>
				<div className="spacer" />
				<label className="check">
					{t("Agent")}
					<select
						className="input"
						value={agentId}
						onChange={(e) => {
							setAgent(e.target.value);
							store("ab.agent", e.target.value);
						}}
					>
						{workChoices(available.agents, agentId).map((choice) => (
							<option key={choice.value} value={choice.value} disabled={choice.disabled}>
								{choice.label}
							</option>
						))}
					</select>
				</label>
				<label className="check">
					{t("Model server")}
					<select
						className="input"
						value={serverId}
						onChange={(e) => {
							setServer(e.target.value);
							store("ab.server", e.target.value);
						}}
					>
						{available.servers.map((s) => (
							<option key={s.id} value={s.id}>
								{s.id} · {s.model}
							</option>
						))}
					</select>
				</label>
				{/* Always shown (read-only unless LM Studio) so switching servers does not shift the top bar. */}
				<label className="check" title={current?.isLmStudio ? undefined : "This server's model is set in config.json."}>
					{t("Model")}
					<select className="input" aria-label={t("Model")} value={current?.isLmStudio ? selectedModel : current?.model ?? ""} disabled={!current?.isLmStudio || modelsLoading || liveModels.length === 0} onChange={(event) => {
						const next = event.target.value;
						setModelByServer((old) => ({ ...old, [serverId]: next }));
						store(`ab.model.${serverId}`, next);
					}}>
						{!current?.isLmStudio ? <option value={current?.model ?? ""}>{current?.model || "—"}</option> : <>
						{liveModels.length === 0 && <option value="">{t("No models loaded")}</option>}
						{liveModels.map((model) => <option key={model} value={model}>{model}</option>)}
						</>}
					</select>
				</label>
				<ModelInfo server={current} model={current?.isLmStudio ? selectedModel : current?.model ?? ""} loadedContext={discoveredServer === serverId ? discoveredContexts[selectedModel] : undefined} />
				<span role="status" className={connected && (!current?.isLmStudio || Boolean(selectedModel)) ? "connection connected" : "connection"}>{error || t(connected ? current?.isLmStudio && !selectedModel ? "No model loaded" : "Connected" : "Connecting…")}</span>
				{guidesOn && <button type="button" className="btn" onClick={() => go("help")}>{t("Help")}</button>}
				{!japanese && evalPlugin && <label className="check">
					<input type="checkbox" checked={lab} onChange={(event) => {
						const enabled = event.target.checked;
						setLab(enabled);
						store("ab.lab", String(enabled));
						if (!enabled && view === "evals") go("work");
					}} />
					{t("Lab tools")}
				</label>}
			</header>
			<nav aria-label={t("Views")} className="activity-bar">
				{views.filter(({ id }) => localizedView(id) === id && (id !== "evals" || (evalPlugin !== null && lab))).map(({ id, label, icon }) =>
					<button type="button" key={id} className="btn btn-ghost" title={t(label)} aria-label={t(label)} aria-pressed={view === id} onClick={() => go(id)}>
						<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round"><path d={icon} /></svg>
					</button>)}
				<div className="activity-spacer" />
				<SettingsMenu settings={settings} change={changeSettings} guidesAllowed={config?.guides !== false} onScanModels={current?.isLmStudio ? () => setModelScan((value) => value + 1) : undefined} modelsLoading={modelsLoading} />
			</nav>
			<ShowVerificationCards.Provider value={settings.verificationCard}>
			<main className={view === "work" ? "screen work-main" : "screen"}>
				{config && <>
				{/* Screens stay mounted so a running session or workflow survives a tab switch. */}
				<div hidden={view !== "work"} style={{ height: "100%" }}>
					<WorkScreen {...props} onChangeSettings={changeSettings} onTraceSession={(id) => { setTraceRunId(""); setTraceSessionId(id); }} />
				</div>
				{!japanese && <div hidden={view !== "workflows"} style={{ height: "100%" }}>
					<WorkflowsScreen {...props} />
				</div>}
				<div hidden={view !== "trace"} style={{ height: "100%" }}>
					<TraceScreen {...props} sessionId={traceSessionId} requestedTraceId={traceRunId} onClearRequestedTrace={() => setTraceRunId("")} visible={view === "trace"} />
				</div>
				<div hidden={view !== "agents"} style={{ height: "100%" }}>
					<AgentsScreen {...props} onChanged={reloadConfig} />
				</div>
				{!japanese && evalPlugin && lab && <div hidden={view !== "evals"} style={{ height: "100%" }}><evalPlugin.EvalsScreen server={serverId} model={selectedModel} /></div>}
				{!japanese && <div hidden={view !== "calc"} style={{ height: "100%" }}>
					<CalculatorsScreen folder={projectFolder} />
				</div>}
				{!japanese && <div hidden={view !== "help"} style={{ height: "100%" }}>
					<HelpScreen onView={go} />
				</div>}
				</>}
			</main>
			</ShowVerificationCards.Provider>
			{tour && config && guidesOn && <GuideTour onClose={closeTour} onView={go} />}
			<footer className="status-bar"><span>{current && `${current.id} · ${selectedModel || current.model}`}</span></footer>
		</div>
	);
}
