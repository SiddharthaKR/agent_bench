import { useEffect, useRef, useState, type FormEvent } from "react";
import { japanese, t, tMessage } from "../i18n.ts";
import { knowledgeApi, type KnowledgeDoc, type KnowledgeSearch } from "./api.ts";
import { KnowledgeSearchSettings } from "./KnowledgeSettings.tsx";

/** Same list as src/knowledge/library.ts: the server checks it again. */
const ACCEPT = ".md,.txt,.rst,.tcl,.xdc,.v,.sv,.vh,.svh,.vhd,.vhdl,.py,.c,.h,.json,.csv,.yaml,.yml,.pdf";
const MAX_BYTES = 1_000_000;
const PDF_MAX_BYTES = 20_000_000;
const isPdf = (name: string) => name.toLowerCase().endsWith(".pdf");
const sentence = (error: unknown) => tMessage(error instanceof Error ? error.message : String(error));

export function formatBytes(bytes: number): string {
	return bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Which agents search a document, as names; empty means every agent. */
export function agentTagText(ids: string[], agents: { id: string; name: string }[]): string {
	if (!ids.length) return t("All agents");
	const names = ids.map((id) => agents.find((agent) => agent.id === id)?.name ?? id).join(japanese ? "、" : ", ");
	return japanese ? `対象：${names}` : `Only for: ${names}`;
}

/** readOnly: a PDF's text, shown but not edited. */
interface Editing { name: string; text: string; isNew: boolean; readOnly?: boolean }

/**
 * The knowledge library in the Agents screen: one list shared by every agent. Documents are added, edited and deleted
 * here; an agent reads them through knowledge_search, which this card can switch on or off for the selected agent.
 * A document can be limited to some agents; untagged documents are searched by every agent.
 */
export function KnowledgeCard({ agentId, agents = [], toolEnabled, toolAvailable, onToolChange }: {
	agentId?: string;
	agents?: { id: string; name: string }[];
	toolEnabled: boolean;
	toolAvailable: boolean;
	onToolChange: (enabled: boolean) => void;
}) {
	const [docs, setDocs] = useState<KnowledgeDoc[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState("");
	const [notice, setNotice] = useState("");
	const [editing, setEditing] = useState<Editing | null>(null);
	const [busy, setBusy] = useState(false);
	const [query, setQuery] = useState("");
	const [hits, setHits] = useState<KnowledgeSearch | null>(null);
	const [tagging, setTagging] = useState<{ name: string; agents: string[] } | null>(null);
	const upload = useRef<HTMLInputElement>(null);

	async function refresh() {
		try { setDocs(await knowledgeApi.list()); setError(""); } catch (e) { setError(sentence(e)); } finally { setLoading(false); }
	}
	useEffect(() => { void refresh(); }, []);

	async function save(event: FormEvent) {
		event.preventDefault();
		if (!editing) return;
		const name = editing.name.trim();
		if (editing.isNew && docs.some((doc) => doc.name === name) && !window.confirm(japanese ? `「${name}」を置き換えますか？` : `Replace ${name}?`)) return;
		setBusy(true);
		try {
			await knowledgeApi.save(name, editing.text);
			setEditing(null);
			setNotice(japanese ? `「${name}」を保存しました。` : `Saved ${name}.`);
			await refresh();
		} catch (e) { setError(sentence(e)); } finally { setBusy(false); }
	}

	async function edit(name: string) {
		setError(""); setNotice("");
		try { const doc = await knowledgeApi.read(name); setEditing({ name: doc.name, text: doc.text, isNew: false, readOnly: isPdf(doc.name) }); } catch (e) { setError(sentence(e)); }
	}

	async function remove(name: string) {
		if (!window.confirm(japanese ? `「${name}」を削除しますか？すべてのエージェントが使えなくなります。` : `Delete ${name}? No agent will be able to look it up.`)) return;
		setBusy(true); setError(""); setNotice("");
		try {
			await knowledgeApi.remove(name);
			if (editing?.name === name) setEditing(null);
			setNotice(japanese ? `「${name}」を削除しました。` : `Deleted ${name}.`);
			await refresh();
		} catch (e) { setError(sentence(e)); } finally { setBusy(false); }
	}

	async function addFiles(files: FileList | null) {
		if (!files?.length) return;
		setBusy(true); setError(""); setNotice("");
		const added: string[] = [];
		const problems: string[] = [];
		for (const file of [...files]) {
			const pdf = isPdf(file.name);
			if (pdf && file.size > PDF_MAX_BYTES) { problems.push(japanese ? `${file.name}：20 MB を超えています。` : `${file.name}: larger than 20 MB.`); continue; }
			if (!pdf && file.size > MAX_BYTES) { problems.push(japanese ? `${file.name}：1 MB を超えています。` : `${file.name}: larger than 1 MB.`); continue; }
			if (docs.some((doc) => doc.name === file.name) && !window.confirm(japanese ? `「${file.name}」を置き換えますか？` : `Replace ${file.name}?`)) continue;
			try { await (pdf ? knowledgeApi.savePdf(file.name, file) : knowledgeApi.save(file.name, await file.text())); added.push(file.name); } catch (e) { problems.push(sentence(e)); }
		}
		if (upload.current) upload.current.value = "";
		if (added.length) setNotice(japanese ? `${added.length} 件追加しました：${added.join("、")}` : `Added ${added.length}: ${added.join(", ")}`);
		if (problems.length) setError(problems.join(" "));
		await refresh();
		setBusy(false);
	}

	async function search(event: FormEvent) {
		event.preventDefault();
		if (!query.trim()) return;
		try { setHits(await knowledgeApi.search(query, agentId)); setError(""); } catch (e) { setError(sentence(e)); }
	}

	async function saveAgents() {
		if (!tagging) return;
		setBusy(true); setError(""); setNotice("");
		try {
			await knowledgeApi.setAgents(tagging.name, tagging.agents);
			setNotice(japanese ? `「${tagging.name}」の対象エージェントを保存しました。` : `Saved the agents for ${tagging.name}.`);
			setTagging(null); setHits(null);
			await refresh();
		} catch (e) { setError(sentence(e)); } finally { setBusy(false); }
	}

	return <section className="card agents-card agents-knowledge" aria-label={t("Knowledge")}>
		<div className="agents-card-head"><h2>{t("Knowledge")}</h2>
			<div className="agents-row">
				<button type="button" className="btn btn-ghost small" disabled={busy} onClick={() => { setError(""); setNotice(""); setEditing({ name: "", text: "", isNew: true }); }}>{t("+ New document")}</button>
				<button type="button" className="btn btn-ghost small" disabled={busy} onClick={() => upload.current?.click()}>{t("Upload files")}</button>
				<input ref={upload} type="file" multiple accept={ACCEPT} hidden aria-label={t("Upload files")} onChange={(event) => void addFiles(event.target.files)} />
			</div>
		</div>
		<p className="small muted">{t("Shared by all agents unless you choose agents for a document. Add notes, guides, examples and PDFs; an agent looks them up with knowledge_search when it needs them.")}</p>
		<label className="check" title={toolAvailable ? undefined : t("This agent does not offer knowledge_search.")}>
			<input type="checkbox" checked={toolEnabled} disabled={!toolAvailable} onChange={(event) => onToolChange(event.target.checked)} />
			{t("This agent can search the knowledge")} <span className="mono small muted">knowledge_search</span>
		</label>
		<KnowledgeSearchSettings onSaved={() => setHits(null)} />
		{error && <div className="tone-bad small" role="alert">{error}</div>}
		{notice && !error && <div className="small muted" role="status">{notice}</div>}
		{editing && <form className="agents-form" onSubmit={(event) => void save(event)}>
			{editing.isNew
				? <label className="field">{t("File name")}<input className="input mono" required placeholder="vivado-ila-notes.md" value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} /></label>
				: <div className="small">{editing.readOnly ? t("Text read from the PDF (read only)") : t("Editing")} <span className="mono">{editing.name}</span></div>}
			<label className="field">{t("Text")}<textarea className="input mono agents-knowledge-text" rows={10} readOnly={editing.readOnly} value={editing.text} onChange={(e) => setEditing({ ...editing, text: e.target.value })} /></label>
			<div className="agents-row">{!editing.readOnly && <button className="btn" type="submit" disabled={busy}>{t("Save document")}</button>}<button type="button" className="btn" onClick={() => setEditing(null)}>{editing.readOnly ? t("Close") : t("Cancel")}</button></div>
		</form>}
		{loading ? <span className="small muted">{t("Loading knowledge…")}</span>
			: docs.length === 0 ? <p className="small muted">{t("No documents yet.")}</p>
				: <div className="agents-knowledge-list" role="list" aria-label={t("Knowledge documents")}>
					{docs.map((doc) => <div className="agents-item" role="listitem" key={doc.name}>
						<span><span className="mono">{doc.name}</span> <span className="small muted">{formatBytes(doc.bytes)}</span>
							{doc.preview && <span className="small muted agents-description">{doc.preview}</span>}
							<span className={`small agents-knowledge-tags${doc.agents.length ? "" : " muted"}`}>{agentTagText(doc.agents, agents)}</span>
							{tagging?.name === doc.name && <span className="agents-knowledge-tagging" role="group" aria-label={japanese ? `「${doc.name}」を検索するエージェント` : `Agents that search ${doc.name}`}>
								<span className="small muted">{japanese ? "このドキュメントを検索するエージェントを選んでください。何も選ばなければ、すべてのエージェントが検索します。" : "Choose the agents that search this document. With none checked, every agent searches it."}</span>
								{agents.map((agent) => <label className="check small" key={agent.id}><input type="checkbox" checked={tagging.agents.includes(agent.id)} onChange={(event) => setTagging({ ...tagging, agents: event.target.checked ? [...tagging.agents, agent.id] : tagging.agents.filter((id) => id !== agent.id) })} />{agent.name}</label>)}
								<span className="agents-row"><button type="button" className="btn small" disabled={busy} onClick={() => void saveAgents()}>{t("Save agents")}</button><button type="button" className="btn small" onClick={() => setTagging(null)}>{t("Cancel")}</button></span>
							</span>}</span>
						<span className="agents-item-actions">
							<button type="button" className="btn btn-ghost small" disabled={busy || !agents.length} onClick={() => setTagging(tagging?.name === doc.name ? null : { name: doc.name, agents: doc.agents })}>{t("Agents")}</button>
							<button type="button" className="btn btn-ghost small" disabled={busy} onClick={() => void edit(doc.name)}>{isPdf(doc.name) ? t("View") : t("Edit")}</button>
							<button type="button" className="btn btn-ghost small" disabled={busy} onClick={() => void remove(doc.name)}>{t("Delete")}</button>
						</span>
					</div>)}
				</div>}
		{docs.length > 0 && <form className="agents-row" onSubmit={(event) => void search(event)}>
			<input className="input agents-knowledge-query" type="search" aria-label={t("Try a search")} placeholder={t("Try a search, as an agent would")} value={query} onChange={(e) => { setQuery(e.target.value); setHits(null); }} />
			<button className="btn" type="submit" disabled={!query.trim()}>{t("Search")}</button>
		</form>}
		{hits && agentId && docs.some((doc) => doc.agents.length) && <div className="small muted">{japanese ? "このエージェントと同じように検索しました。ほかのエージェント専用のドキュメントは含みません。" : "Searched as this agent would: documents only for other agents are left out."}</div>}
		{hits?.note && <div className="small tone-bad" role="status">{tMessage(hits.note)} {t("Keyword results only.")}</div>}
		{hits && (hits.hits.length === 0
			? <p className="small muted">{t("No passage matches those words.")}</p>
			: <ol className="agents-knowledge-hits" aria-label={hits.mode === "hybrid" ? t("Keyword + embedding search") : t("Keyword search")}>{hits.hits.map((hit, i) => <li key={i}>
				<span className="mono small">{hit.name}{hit.heading ? ` § ${hit.heading}` : ""}</span>
				<span className="small muted agents-description">{hit.text.length > 280 ? `${hit.text.slice(0, 279)}…` : hit.text}</span>
			</li>)}</ol>)}
	</section>;
}
