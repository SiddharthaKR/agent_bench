import { t, tMessage, japanese, agentName, agentText } from "../i18n.ts";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ScreenProps } from "../App.tsx";
import type { AgentDetail, McpLibraryInfo, McpServerInfo, SkillInfo, ToolInfo } from "../../../src/shared/agents.ts";
import { api } from "../api.ts";
import { agentExtraApi, type SkillPreviewCandidate } from "./api.ts";
import { KnowledgeCard } from "./KnowledgeCard.tsx";
import { agentUpdate, allMcpToolsEnabled, filterAgentItems, formatMcpArguments, parseMcpArguments, toggleMcpTool, type McpServerWithTools } from "./logic.ts";
import "./agents.css";

const snapshot = (agent: AgentDetail) => JSON.stringify(agentUpdate(agent));
const sentence = (error: unknown) => error instanceof Error ? error.message : String(error);

function AgentItemList({ label, empty, children }: { label: string; empty?: boolean; children: ReactNode }) {
	return <div className="agents-picker-group">
		<h3>{label}</h3>
		{empty ? <p className="small muted">{t("None")}</p> : <div className="agents-picker-list" role="region" aria-label={label} tabIndex={0}>{children}</div>}
	</div>;
}

export function ToolsCard({ tools, onChange }: { tools: ToolInfo[]; onChange: (tools: ToolInfo[]) => void }) {
	const [query, setQuery] = useState("");
	const { enabled, available } = filterAgentItems(tools, query, (tool) => tool.summary);
	const groups = [
		{ name: "Built-in", items: available.filter((tool) => (!tool.group || tool.group === "built-in") && tool.subgroup !== "network") },
		{ name: "Network", items: available.filter((tool) => tool.subgroup === "network") },
		{ name: "Research", items: available.filter((tool) => tool.group === "research") },
		{ name: "Project", items: available.filter((tool) => tool.group === "project") },
	];

	function renderTool(tool: ToolInfo) {
		const action = tool.enabled ? "Disable" : "Enable";
		return <div className="agents-item" key={tool.name}>
			<span><span className="mono agents-tool">{tool.name}</span>{tool.connectorEnabled === false && <span className="small muted"> {t("(connector off)")}</span>}
				<span className="small muted agents-description">{agentText(tool.summary)}</span></span>
			<button type="button" className="btn btn-ghost small" aria-label={`${action} tool ${tool.name}`} onClick={() => onChange(tools.map((item) => item.name === tool.name ? { ...item, enabled: !item.enabled } : item))}>{t(action)}</button>
		</div>;
	}

	return <section className="card agents-card">
		<h2>{t("Tools")}</h2>
		<input type="search" className="input" aria-label={t("Search tools")} placeholder={t("Search tools")} value={query} onChange={(event) => setQuery(event.target.value)} />
		<AgentItemList label={t("Enabled tools")} empty={!enabled.length}>{enabled.map(renderTool)}</AgentItemList>
		<AgentItemList label={t("Available tools")} empty={!available.length}>
			{groups.filter((group) => group.items.length > 0).map((group) => <div key={group.name}>
				<h4 className="small muted">{t(group.name)}</h4>
				{group.items.map(renderTool)}
			</div>)}
		</AgentItemList>
	</section>;
}

export function SkillsPicker({ skills, onChange, onEdit }: {
	skills: SkillInfo[];
	onChange: (skills: SkillInfo[]) => void;
	onEdit: (name: string) => void;
}) {
	const [query, setQuery] = useState("");
	const { enabled, available } = filterAgentItems(skills, query, (skill) => skill.description);

	function renderSkill(skill: SkillInfo) {
		const action = skill.enabled ? "Disable" : "Enable";
		return <div className="agents-item" key={skill.name}>
			<span><span className="mono agents-tool">{skill.name}</span>
				{skill.global && <span className="small muted"> {t("· Global library")}</span>}
				<span className="small muted agents-description">{agentText(skill.description)}</span>
				<span className="small muted">{skill.always ? t("Always in the prompt when enabled") : t("Loaded on request")}</span>
			</span>
			<div className="agents-item-actions">
				<button type="button" className="btn btn-ghost small" aria-label={`${action} skill ${skill.name}`} onClick={() => onChange(skills.map((item) => item.name === skill.name ? { ...item, enabled: !item.enabled } : item))}>{t(action)}</button>
				{!skill.global && <button type="button" className="btn btn-ghost small" aria-label={`Edit skill ${skill.name}`} onClick={() => onEdit(skill.name)}>{t("Edit")}</button>}
			</div>
		</div>;
	}

	return <>
		<input type="search" className="input" aria-label={t("Search skills")} placeholder={t("Search skills")} value={query} onChange={(event) => setQuery(event.target.value)} />
		<AgentItemList label={t("Enabled skills")} empty={!enabled.length}>{enabled.map(renderSkill)}</AgentItemList>
		<AgentItemList label={t("Available skills")} empty={!available.length}>{available.map(renderSkill)}</AgentItemList>
	</>;
}
export function McpCard({
	agentId,
	servers,
	onChange,
	initialLibrary = [],
	initialMode = "closed",
	initialDiscovered = {},
}: {
	agentId: string;
	servers: McpServerWithTools[];
	onChange: (servers: McpServerWithTools[]) => void;
	initialLibrary?: McpLibraryInfo[];
	initialMode?: "closed" | "library" | "form" | "json";
	initialDiscovered?: Record<string, { name: string; description: string }[]>;
}) {
	const [mode, setMode] = useState<"closed" | "library" | "form" | "json">(initialMode);
	const [library, setLibrary] = useState<McpLibraryInfo[]>(initialLibrary);
	const [libraryLoading, setLibraryLoading] = useState(false);
	const [name, setName] = useState("");
	const [transport, setTransport] = useState<"command" | "url">("command");
	const [command, setCommand] = useState("");
	const [args, setArgs] = useState("");
	const [url, setUrl] = useState("");
	const [jsonText, setJsonText] = useState("");
	const [rejected, setRejected] = useState<{ name: string; reason: string }[]>([]);
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const [testing, setTesting] = useState<string | null>(null);
	const [testErrors, setTestErrors] = useState<Record<string, string>>({});
	const [discovered, setDiscovered] = useState<Record<string, { name: string; description: string }[]>>(initialDiscovered);

	async function openLibrary() {
		setMode("library");
		setError("");
		setLibraryLoading(true);
		try {
			setLibrary(await agentExtraApi.listMcpLibrary());
		} catch (failure) {
			setError(sentence(failure));
		} finally {
			setLibraryLoading(false);
		}
	}

	async function runTest(server: McpServerWithTools) {
		setTesting(server.name);
		setTestErrors((old) => ({ ...old, [server.name]: "" }));
		try {
			const res = await agentExtraApi.testMcpServer(agentId, server);
			setDiscovered((old) => ({ ...old, [server.name]: res.tools }));
		} catch (failure) {
			setTestErrors((old) => ({ ...old, [server.name]: sentence(failure) }));
		} finally {
			setTesting(null);
		}
	}

	async function addFromJson(event: React.FormEvent) {
		event.preventDefault();
		setError("");
		setRejected([]);
		try {
			const res = await agentExtraApi.parseMcpJson(agentId, jsonText);
			setRejected(res.rejected);
			const existing = new Set(servers.map((s) => s.name));
			const added = res.servers.filter((s) => !existing.has(s.name));
			if (added.length) onChange([...servers, ...added]);
			if (!res.rejected.length && added.length) {
				setMode("closed");
				setJsonText("");
			}
		} catch (failure) {
			setError(sentence(failure));
		}
	}

	async function createAndAttach(event: React.FormEvent) {
		event.preventDefault();
		setError("");
		setBusy(true);
		try {
			if (servers.some((server) => server.name === name)) throw new Error("MCP server names must be unique.");
			const created = await agentExtraApi.addMcpLibraryServer(
				transport === "url"
					? { name, url: url.trim() }
					: { name, command: command.trim(), args: parseMcpArguments(args) },
			);
			setLibrary((old) => [...old.filter((s) => s.name !== created.name), created]);
			onChange([...servers, {
				name: created.name,
				use: created.name,
				command: created.command,
				args: created.args,
				...(created.url ? { url: created.url } : {}),
				enabled: true,
				...(created.envKeys ? { envKeys: created.envKeys } : {}),
			}]);
			setMode("closed");
			setName("");
			setTransport("command");
			setCommand("");
			setArgs("");
			setUrl("");
		} catch (failure) {
			setError(sentence(failure));
		} finally {
			setBusy(false);
		}
	}

	return <section className="card agents-card"><h2>{t("MCP servers")}</h2>
		{servers.length ? servers.map((server, index) => {
			const tools = discovered[server.name];
			const allNames = tools?.map((t) => t.name) ?? server.tools ?? [];
			const showAllWarn = (tools ? allMcpToolsEnabled(server.tools, allNames) : server.tools === undefined) && (tools ? tools.length > 1 : true);
			return <div key={server.name} className="agents-mcp-item">
				<div className="agents-mcp-row">
					<label className="agents-check"><input type="checkbox" checked={server.enabled} onChange={(event) => onChange(servers.map((item, i) => i === index ? { ...item, enabled: event.target.checked } : item))} /><span>{server.name} <span className="pill">{server.use ? "from library" : "only this agent"}</span><span className="mono small muted agents-description">{server.missing ? "(missing from library)" : server.url ?? formatMcpArguments([server.command, ...server.args])}</span></span></label>
					<div className="agents-row">
						<button type="button" className="btn" disabled={testing === server.name || server.missing} onClick={() => void runTest(server)}>{testing === server.name ? "Testing…" : "Test connection"}</button>
						<button type="button" className="btn" aria-label={`Remove MCP server ${server.name}`} onClick={() => onChange(servers.filter((_, i) => i !== index))}>{t("Remove")}</button>
					</div>
				</div>
				{testErrors[server.name] && <div className="tone-bad small" role="alert">{testErrors[server.name]}</div>}
				{tools && <div className="agents-mcp-tools">
					{tools.length === 0 ? <span className="small muted">{t("Server reported no tools.")}</span> : tools.map((tool) => {
						const checked = server.tools === undefined || server.tools.includes(tool.name);
						return <label className="agents-check small" key={tool.name}>
							<input type="checkbox" checked={checked} onChange={() => onChange(servers.map((item, i) => i === index ? { ...item, tools: toggleMcpTool(item.tools, allNames, tool.name) } : item))} />
							<span><span className="mono">{tool.name}</span>{tool.description ? <span className="muted"> — {tool.description}</span> : null}</span>
						</label>;
					})}
				</div>}
				{showAllWarn && <p className="small tone-warn">{t("All tools enabled; many tools slow local models.")}</p>}
			</div>;
		}) : <p className="muted">{t("No MCP servers connected.")}</p>}
		<div className="agents-row">
			<button type="button" className="btn btn-dashed" onClick={() => void openLibrary()}>{t("+ Add MCP")}</button>
			<button type="button" className="btn btn-dashed" onClick={() => { setMode("form"); setError(""); }}>{t("New MCP server…")}</button>
			<button type="button" className="btn btn-dashed" onClick={() => { setMode("json"); setError(""); setRejected([]); }}>{t("Paste MCP JSON")}</button>
		</div>
		{mode === "library" && <div className="agents-form">
			{libraryLoading ? <span className="small muted">{t("Loading MCP library…")}</span>
				: library.length === 0 ? <span className="small muted">{t("No MCP servers in the library yet.")}</span>
					: library.map((lib) => {
						const attached = servers.some((s) => s.name === lib.name);
						const knownCount = discovered[lib.name]?.length;
						return <div key={lib.name} className="agents-mcp-row">
							<span><span className="mono">{lib.name}</span>{knownCount !== undefined ? <span className="small muted"> · {knownCount} {knownCount === 1 ? "tool" : "tools"}</span> : null}<span className="mono small muted agents-description">{lib.url ?? formatMcpArguments([lib.command, ...lib.args])}</span></span>
							<button type="button" className="btn" disabled={attached} onClick={() => {
								onChange([...servers, {
									name: lib.name,
									use: lib.name,
									command: lib.command,
									args: lib.args,
									...(lib.url ? { url: lib.url } : {}),
									enabled: true,
									...(lib.envKeys ? { envKeys: lib.envKeys } : {}),
								}]);
								setMode("closed");
							}}>{attached ? "Attached" : "Attach"}</button>
						</div>;
					})}
			{error && <div className="tone-bad small" role="alert">{error}</div>}
			<div className="agents-row"><button type="button" className="btn" onClick={() => setMode("closed")}>{t("Close")}</button></div>
		</div>}
		{mode === "form" && <form className="agents-form" onSubmit={(event) => void createAndAttach(event)}>
			<label className="field">{t("Name")}<input className="input" required pattern="[a-z0-9][a-z0-9_]{0,23}" maxLength={24} title={t("Lowercase letters, digits and underscores")} value={name} disabled={busy} onChange={(event) => setName(event.target.value)} /></label>
			<div className="agents-row">
				<label className="check"><input type="radio" name="mcp-transport" checked={transport === "command"} disabled={busy} onChange={() => setTransport("command")} />{t("Local command")}</label>
				<label className="check"><input type="radio" name="mcp-transport" checked={transport === "url"} disabled={busy} onChange={() => setTransport("url")} />{t("Web address (URL)")}</label>
			</div>
			{transport === "url"
				? <label className="field">Address<input className="input mono" required type="url" placeholder="http://127.0.0.1:8080/mcp/doc-search" value={url} disabled={busy} onChange={(event) => setUrl(event.target.value)} /></label>
				: <>
					<label className="field">{t("Command")}<input className="input mono" required pattern=".*\S.*" value={command} disabled={busy} onChange={(event) => setCommand(event.target.value)} /></label>
					<label className="field">{t("Arguments")}<input className="input mono" value={args} disabled={busy} onChange={(event) => setArgs(event.target.value)} /><span className="small muted">{t("Space-separated, double quotes for an argument with spaces.")}</span></label>
				</>}
			{error && <div className="tone-bad" role="alert">{error}</div>}
			<div className="agents-row"><button className="btn" type="submit" disabled={busy}>{t("Save & attach")}</button><button type="button" className="btn" disabled={busy} onClick={() => setMode("closed")}>{t("Cancel")}</button></div>
		</form>}
		{mode === "json" && <form className="agents-form" onSubmit={(event) => void addFromJson(event)}>
			<label className="field">{t("Claude or VS Code JSON")}<textarea className="input mono" rows={6} required placeholder='{"mcpServers": {...}} or {"servers": {...}}' value={jsonText} onChange={(event) => setJsonText(event.target.value)} /></label>
			{rejected.length > 0 && <div className="tone-warn small" role="alert">{rejected.map((r) => `${r.name}: ${r.reason}`).join("; ")}</div>}
			{error && <div className="tone-bad" role="alert">{error}</div>}
			<div className="agents-row"><button className="btn" type="submit">{t("Add servers")}</button><button type="button" className="btn" onClick={() => setMode("closed")}>{t("Cancel")}</button></div>
		</form>}
		<p className="small muted">{t("Each tool of an enabled server is added to this agent's prompt. Keep the list short.")}</p>
	</section>;
}

export function AgentsScreen(props: ScreenProps & { onChanged: () => void | Promise<void> }) {
	const [agents, setAgents] = useState<AgentDetail[]>([]);
	const drafts = useRef<AgentDetail[]>([]);
	const [selected, setSelected] = useState(props.agent);
	const [saved, setSaved] = useState<Record<string, string>>({});
	const [errors, setErrors] = useState<Record<string, string>>({});
	const [loading, setLoading] = useState(true);
	const [busy, setBusy] = useState(false);
	const [adding, setAdding] = useState(false);
	const [newId, setNewId] = useState("");
	const [newName, setNewName] = useState("");
	const [importing, setImporting] = useState(false);
	const [importSourceType, setImportSourceType] = useState<"path" | "git">("path");
	const [importSource, setImportSource] = useState("");
	const [previewId, setPreviewId] = useState("");
	const [candidates, setCandidates] = useState<(SkillPreviewCandidate & { selected: boolean; targetName: string; replace: boolean })[]>([]);
	const [importError, setImportError] = useState("");
	const [importBusy, setImportBusy] = useState(false);
	const [editingSkill, setEditingSkill] = useState<{ name: string; description: string; always: boolean; text: string } | null>(null);
	/** True while the skill form is for a new skill, so its name can be typed. */
	const [newSkill, setNewSkill] = useState(false);
	const [skillError, setSkillError] = useState("");
	const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
	const saves = useRef(new Map<string, Promise<void>>());
	const deleting = useRef(new Set<string>());
	const mounted = useRef(true);
	const changed = useRef(props.onChanged);
	changed.current = props.onChanged;
	const agent = agents.find((item) => item.id === selected);

	function replace(items: AgentDetail[]) {
		drafts.current = items;
		setAgents(items);
	}
	function report(id: string, error: unknown) {
		if (mounted.current) setErrors((old) => ({ ...old, [id]: sentence(error) }));
	}
	function save(item: AgentDetail): Promise<void> {
		const pending = (saves.current.get(item.id) ?? Promise.resolve()).catch(() => {}).then(async () => {
			const result = await api.saveAgent(item.id, agentUpdate(item), props.folder);
			if (!mounted.current) return;
			setSaved((old) => ({ ...old, [item.id]: snapshot(item) }));
			setErrors((old) => ({ ...old, [item.id]: "" }));
			replace(drafts.current.map((current) => current.id === item.id ? { ...current, promptChars: result.promptChars } : current));
			await changed.current();
		});
		saves.current.set(item.id, pending);
		return pending;
	}
	function schedule(item: AgentDetail) {
		clearTimeout(timers.current.get(item.id));
		timers.current.set(item.id, setTimeout(() => {
			timers.current.delete(item.id);
			void save(item).catch((error: unknown) => report(item.id, error));
		}, 800));
	}
	function edit(next: AgentDetail, persistImmediately = false) {
		if (deleting.current.has(next.id)) return;
		replace(drafts.current.map((item) => item.id === next.id ? next : item));
		if (persistImmediately) {
			clearTimeout(timers.current.get(next.id));
			timers.current.delete(next.id);
			void save(next).catch((error: unknown) => report(next.id, error));
		} else {
			schedule(next);
		}
	}

	useEffect(() => {
		mounted.current = true;
		let cancelled = false;
		void api.agents(props.folder).then((items) => {
			if (cancelled) return;
			replace(items);
			// A folder that failed to load earlier must not leave its error behind.
			setErrors((old) => ({ ...old, "": "" }));
			setSaved(Object.fromEntries(items.map((item) => [item.id, snapshot(item)])));
			setSelected((id) => items.some((item) => item.id === id) ? id : items[0]?.id ?? "");
		}, (error: unknown) => { if (!cancelled) report("", error); }).finally(() => { if (!cancelled) setLoading(false); });
		return () => {
			cancelled = true;
			mounted.current = false;
			for (const timer of timers.current.values()) clearTimeout(timer);
		};
	}, [props.folder]);

	async function create() {
		setBusy(true);
		setErrors((old) => ({ ...old, "": "" }));
		try {
			const item = await api.createAgent(newId, newName);
			if (!mounted.current) return;
			replace([...drafts.current.map((current) => ({ ...current, subagents: [...current.subagents, { id: item.id, name: item.name, enabled: false }] })), item]);
			setSaved((old) => ({ ...old, [item.id]: snapshot(item) }));
			setSelected(item.id);
			setAdding(false); setNewId(""); setNewName("");
			await changed.current();
		} catch (error) { report("", error); }
		finally { if (mounted.current) setBusy(false); }
	}
	async function remove() {
		if (!agent || !window.confirm(japanese ? `「${agent.name}」を削除しますか？` : `Delete ${agent.name}?`)) return;
		const id = agent.id;
		setBusy(true);
		deleting.current.add(id);
		clearTimeout(timers.current.get(id));
		timers.current.delete(id);
		try {
			await saves.current.get(id)?.catch(() => {});
			await api.deleteAgent(id);
			if (!mounted.current) return;
			const remaining = drafts.current.filter((item) => item.id !== id).map((item) => ({ ...item, subagents: item.subagents.filter((subagent) => subagent.id !== id) }));
			replace(remaining);
			setSelected((current) => current === id ? remaining[0]?.id ?? "" : current);
			await changed.current();
		} catch (error) {
			report(id, error);
			const draft = drafts.current.find((item) => item.id === id);
			if (draft && mounted.current && saved[id] !== snapshot(draft)) schedule(draft);
		} finally { deleting.current.delete(id); if (mounted.current) setBusy(false); }
	}

	return <div className="agents-screen">
		<aside className="card agents-list" aria-label={t("Agents")}>
			<span className="label">{t("Agents")}</span>
			{agents.map((item) => <button type="button" className="btn agents-choice" key={item.id} aria-pressed={selected === item.id} onClick={() => setSelected(item.id)}><span>{item.name ? agentName(item) : t("Unnamed agent")}</span><span className="small muted">{item.tools.filter((tool) => tool.enabled).length} {t("tools")} · {item.skills.filter((skill) => skill.enabled).length} {t("skills")}</span></button>)}
			{loading && <span className="muted">{t("Loading agents…")}</span>}
			<button type="button" className="btn btn-dashed" disabled={loading || busy} onClick={() => setAdding(true)}>{t("Add agent")}</button>
			{adding && <form className="agents-form" onSubmit={(event) => { event.preventDefault(); void create(); }}>
				<label className="field">Id<input className="input mono" required pattern="[a-z0-9][a-z0-9-]{0,31}" maxLength={32} title={t("Lowercase letters, digits and dashes")} value={newId} disabled={busy} onChange={(event) => setNewId(event.target.value)} /></label>
				<label className="field">{t("Name")}<input className="input" required value={newName} disabled={busy} onChange={(event) => setNewName(event.target.value)} /></label>
				<div className="agents-row"><button className="btn" disabled={busy}>{t("Create")}</button><button type="button" className="btn" disabled={busy} onClick={() => { setAdding(false); setNewId(""); setNewName(""); }}>{t("Cancel")}</button></div>
			</form>}
		</aside>
		<div className="agents-main">
			{agent ? <>
				<header className="agents-row agents-header"><h1>{t("Setup:")} {agentName(agent)}</h1><span className="mono muted">agents/{agent.id}/</span><span className={`pill ${saved[agent.id] === snapshot(agent) && !errors[agent.id] ? "" : "warn"}`} role="status">{saved[agent.id] === snapshot(agent) && !errors[agent.id] ? t("Saved") : t("Unsaved")}</span><span className="small muted">{t("System prompt:")} {agent.promptChars} {t("characters")}</span></header>
				{errors[agent.id] && <div className="tone-bad" role="alert">{tMessage(errors[agent.id] ?? "")}</div>}
			</> : !loading && <p className="muted">{t("No agents yet.")}</p>}
			{errors[""] && <div className="tone-bad" role="alert">{tMessage(errors[""] ?? "")}</div>}
			{agent && <>
				<fieldset className="agents-grid" disabled={busy} aria-label={`Setup ${agent.name}`}>
					<section className="card agents-card agents-prompt"><h2>{t("System prompt")}</h2><label className="field">prompt.md<textarea className="input mono" rows={10} value={agent.prompt} onChange={(event) => edit({ ...agent, prompt: event.target.value })} /></label></section>
					<section className="card agents-card"><h2>{t("Basics")}</h2>
						<label className="field">{t("Name")}<input className="input" value={agent.name} onChange={(event) => edit({ ...agent, name: event.target.value })} /></label>
						<label className="field">{t("Most tool calls per run")}<input className="input" type="number" min={1} max={200} value={agent.maxTurns} onChange={(event) => edit({ ...agent, maxTurns: Number(event.target.value) })} /></label>
						<label className="field">{t("Time limit, seconds")}<input className="input" type="number" min={30} max={7200} placeholder={t("No limit")} value={agent.maxSeconds ?? ""} onChange={(event) => edit({ ...agent, maxSeconds: event.target.value === "" ? null : Number(event.target.value) })} /></label>
						<label className="field">{t("Rewrite whole file under this many lines")}<input className="input" type="number" min={0} max={2000} value={agent.smallFileLines} onChange={(event) => edit({ ...agent, smallFileLines: Number(event.target.value) })} /></label>
						<label className="check"><input type="checkbox" checked={agent.trimContext} onChange={(event) => edit({ ...agent, trimContext: event.target.checked })} />{t("Trim old tool output from the context")}</label>
					</section>
					<ToolsCard key={`tools:${agent.id}`} tools={agent.tools} onChange={(tools) => edit({ ...agent, tools }, true)} />
					<section className="card agents-card"><div className="agents-card-head"><h2>{t("Skills")}</h2>
						<button type="button" className="btn btn-ghost small" onClick={() => { setSkillError(""); setNewSkill(true); setEditingSkill({ name: "", description: "", always: false, text: "" }); }}>{t("+ New skill")}</button></div>
						<SkillsPicker key={agent.id} skills={agent.skills} onChange={(skills) => edit({ ...agent, skills }, true)} onEdit={(name) => {
							setSkillError("");
							void agentExtraApi.readSkill(agent.id, name).then((loaded) => { setNewSkill(false); setEditingSkill(loaded); }).catch((e) => setSkillError(sentence(e)));
						}} />
						{skillError && <div className="tone-bad small" role="alert">{skillError}</div>}
						{editingSkill && <form className="agents-form" onSubmit={(event) => {
							event.preventDefault();
							void agentExtraApi.saveSkill(agent.id, editingSkill.name, editingSkill).then(async () => {
								const refreshed = await api.agent(agent.id);
								// Take only the skill list from the server: other edits on this screen may not be saved yet.
								const current = drafts.current.find((c) => c.id === agent.id) ?? agent;
								const merged = { ...current, skills: refreshed.skills.map((s) => ({ ...s, enabled: current.skills.find((old) => old.name === s.name)?.enabled ?? s.enabled })) };
								// A new skill is switched on for this agent straight away (saved like any other change).
								if (newSkill) edit({ ...merged, skills: merged.skills.map((s) => s.name === editingSkill.name ? { ...s, enabled: true } : s) });
								else replace(drafts.current.map((c) => c.id === agent.id ? merged : c));
								setNewSkill(false);
								setEditingSkill(null);
							}).catch((e) => setSkillError(sentence(e)));
						}}>
							{newSkill
								? <label className="field">{t("Name (lowercase letters, digits, dashes)")}<input className="input mono" required pattern="[a-z0-9-]{1,64}" placeholder="my-skill" value={editingSkill.name} onChange={(e) => setEditingSkill({ ...editingSkill, name: e.target.value })} /></label>
								: <div className="small">{t("Editing")} <span className="mono">{editingSkill.name}</span></div>}
							<label className="field">{t("Description")}<input className="input" required value={editingSkill.description} onChange={(e) => setEditingSkill({ ...editingSkill, description: e.target.value })} /></label>
							<label className="check"><input type="checkbox" checked={editingSkill.always} onChange={(e) => setEditingSkill({ ...editingSkill, always: e.target.checked })} />{t("Always in the prompt")}</label>
							<label className="field">Body<textarea className="input mono" rows={6} value={editingSkill.text} onChange={(e) => setEditingSkill({ ...editingSkill, text: e.target.value })} /></label>
							<div className="agents-row"><button className="btn" type="submit">{t("Save skill")}</button><button type="button" className="btn" onClick={() => setEditingSkill(null)}>{t("Cancel")}</button></div>
						</form>}
						<button type="button" className="btn btn-dashed" onClick={() => { setImporting(true); setImportError(""); setCandidates([]); setPreviewId(""); }}>{t("Import skill")}</button>
						{importing && <div className="agents-form">
							<div className="agents-row">
								<label className="check"><input type="radio" checked={importSourceType === "path"} onChange={() => setImportSourceType("path")} />{t("File or folder")}</label>
								<label className="check"><input type="radio" checked={importSourceType === "git"} onChange={() => setImportSourceType("git")} />{t("Git URL")}</label>
							</div>
							<label className="field">{importSourceType === "git" ? "Repository URL (https://)" : "Path to SKILL.md or folder"}<input className="input mono" value={importSource} onChange={(e) => setImportSource(e.target.value)} placeholder={importSourceType === "git" ? "https://github.com/..." : "C:\\path\\to\\SKILL.md"} /></label>
							<div className="agents-row">
								<button type="button" className="btn" disabled={importBusy || !importSource.trim()} onClick={() => {
									setImportBusy(true);
									setImportError("");
									void agentExtraApi.previewSkills(agent.id, importSourceType, importSource).then((res) => {
										setPreviewId(res.previewId);
										setCandidates(res.candidates.map((c) => ({ ...c, selected: !c.error, targetName: c.suggestedName, replace: false })));
									}).catch((e) => setImportError(sentence(e))).finally(() => setImportBusy(false));
								}}>{importBusy ? "Checking…" : "Preview"}</button>
								<button type="button" className="btn" onClick={() => { setImporting(false); setCandidates([]); setPreviewId(""); }}>{t("Cancel")}</button>
							</div>
							{importError && <div className="tone-bad small" role="alert">{importError}</div>}
							{candidates.length > 0 && <>
								<div className="agents-form agents-picker-list" role="region" aria-label={t("Skills to import")} tabIndex={0}>
									{candidates.map((c, idx) => <div key={idx} className="agents-mcp-item">
										<label className="agents-check">
											<input type="checkbox" disabled={Boolean(c.error)} checked={c.selected} onChange={(e) => setCandidates((old) => old.map((item, i) => i === idx ? { ...item, selected: e.target.checked } : item))} />
											<span>{c.name} <span className="small muted">({c.bodyChars} {t("chars")}{c.supportingCount ? `, ${c.supportingCount} files` : ""})</span><span className="small muted agents-description">{c.description}</span></span>
										</label>
										{c.error ? <div className="tone-bad small">{c.error}</div> : <div className="agents-row">
											<input className="input mono" value={c.targetName} onChange={(e) => setCandidates((old) => old.map((item, i) => i === idx ? { ...item, targetName: e.target.value } : item))} />
											{c.hasConflict && <label className="check small"><input type="checkbox" checked={c.replace} onChange={(e) => setCandidates((old) => old.map((item, i) => i === idx ? { ...item, replace: e.target.checked } : item))} />{t("Replace existing")}</label>}
										</div>}
									</div>)}
								</div>
								<button type="button" className="btn" disabled={importBusy || !candidates.some((c) => c.selected)} onClick={() => {
									setImportBusy(true);
									setImportError("");
									const selections = candidates.filter((c) => c.selected).map((c) => ({ index: c.index, name: c.targetName, ...(c.replace ? { conflict: "replace" as const } : {}) }));
									void agentExtraApi.importSkills(agent.id, previewId, selections).then(async () => {
										const refreshed = await api.agent(agent.id);
										replace(drafts.current.map((cur) => cur.id === agent.id ? {
											...cur,
											skills: refreshed.skills.map((skill) => ({
												...skill, enabled: cur.skills.find((old) => old.name === skill.name)?.enabled ?? skill.enabled,
											})),
										} : cur));
										setImporting(false); setCandidates([]); setPreviewId("");
										await changed.current();
									}).catch((e) => setImportError(sentence(e))).finally(() => setImportBusy(false));
								}}>{t("Import selected")}</button>
							</>}
						</div>}
					</section>
					<KnowledgeCard
						agentId={agent.id}
						agents={agents.map((item) => ({ id: item.id, name: agentName(item) }))}
						toolAvailable={agent.tools.some((tool) => tool.name === "knowledge_search")}
						toolEnabled={agent.tools.some((tool) => tool.name === "knowledge_search" && tool.enabled)}
						onToolChange={(enabled) => edit({ ...agent, tools: agent.tools.map((tool) => tool.name === "knowledge_search" ? { ...tool, enabled } : tool) }, true)} />
					<section className="card agents-card"><h2>{t("Sub-agents")}</h2>{agent.subagents.length ? agent.subagents.map((subagent) => <label className="check" key={subagent.id}><input type="checkbox" checked={subagent.enabled} onChange={(event) => edit({ ...agent, subagents: agent.subagents.map((item) => item.id === subagent.id ? { ...item, enabled: event.target.checked } : item) })} />{agentName(agents.find((item) => item.id === subagent.id) ?? subagent)}</label>) : <p className="muted">{t("No other agents yet.")}</p>}</section>
					<McpCard key={`mcp:${agent.id}`} agentId={agent.id} servers={agent.mcp as McpServerWithTools[]} onChange={(mcp) => edit({ ...agent, mcp: mcp as McpServerInfo[] })} />
				</fieldset>
				<div className="agents-delete"><button type="button" className="btn btn-danger" disabled={busy} onClick={() => void remove()}>{t("Delete agent")}</button></div>
			</>}
		</div>
	</div>;
}
