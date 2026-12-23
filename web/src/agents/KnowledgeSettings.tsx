import { useEffect, useState } from "react";
import { japanese, t, tMessage } from "../i18n.ts";
import { knowledgeApi, type KnowledgeEmbedStatus, type KnowledgeServerModels, type KnowledgeSettings } from "./api.ts";

const sentence = (error: unknown) => tMessage(error instanceof Error ? error.message : String(error));

export function embedStatusText(status: KnowledgeEmbedStatus): string {
	const { embedded, total, model } = status;
	if (status.running) return japanese ? `埋め込み中… ${total} 件中 ${embedded} 件` : `Embedding… ${embedded} of ${total} documents`;
	return japanese ? `${total} 件中 ${embedded} 件を ${model} で埋め込み済み。` : `Embedded ${embedded} of ${total} documents with ${model}.`;
}

/**
 * How the knowledge library is searched: keywords only, or keywords plus an embedding model on one of the configured
 * model servers (the same idea as `rag.py ingest --embed`). Saved in config.local.json; every agent uses it.
 */
export function KnowledgeSearchSettings({ onSaved }: { onSaved?: () => void }) {
	const [settings, setSettings] = useState<KnowledgeSettings | null>(null);
	const [open, setOpen] = useState(false);
	const [server, setServer] = useState("");
	const [model, setModel] = useState("");
	const [lists, setLists] = useState<KnowledgeServerModels[] | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [notice, setNotice] = useState("");

	function take(next: KnowledgeSettings, resetDraft: boolean) {
		setSettings(next);
		if (resetDraft) { setServer(next.server); setModel(next.model); }
	}

	useEffect(() => {
		let mounted = true;
		knowledgeApi.settings().then((next) => { if (mounted) take(next, true); }).catch((e) => { if (mounted) setError(sentence(e)); });
		return () => { mounted = false; };
	}, []);

	// While documents are being embedded, follow the progress.
	const running = Boolean(settings?.status?.running);
	useEffect(() => {
		if (!running) return;
		const timer = window.setInterval(() => { knowledgeApi.settings().then((next) => take(next, false)).catch(() => {}); }, 1500);
		return () => window.clearInterval(timer);
	}, [running]);

	// The models each configured server offers, read once when the settings open.
	useEffect(() => {
		if (!open || lists) return;
		let mounted = true;
		knowledgeApi.models().then((found) => { if (mounted) setLists(found.servers); }).catch(() => { if (mounted) setLists([]); });
		return () => { mounted = false; };
	}, [open, lists]);
	const current = lists?.find((list) => list.server === server);
	const models = current?.models ?? [];
	const unreachable = Boolean(server && current && !current.reachable);
	const detected = (lists ?? []).flatMap((list) => list.models.filter((m) => m.embedding).map((m) => `${m.id} (${list.server})`));

	function pickServer(next: string) {
		setServer(next);
		// A server's first embedding model is the natural choice; a chat model never is.
		const first = lists?.find((list) => list.server === next)?.models.find((m) => m.embedding);
		if (next && first && (!model.trim() || !lists?.find((list) => list.server === next)?.models.some((m) => m.id === model.trim() && m.embedding))) setModel(first.id);
	}

	async function save() {
		setBusy(true); setError(""); setNotice("");
		try {
			take(await knowledgeApi.saveSettings(server, server ? model.trim() : ""), true);
			setNotice(server ? t("Saved. Documents are being embedded in the background.") : t("Saved. Knowledge search uses keywords only."));
			onSaved?.();
		} catch (e) { setError(sentence(e)); } finally { setBusy(false); }
	}

	async function embedAgain() {
		setBusy(true); setError(""); setNotice("");
		try { take(await knowledgeApi.embedAgain(), false); } catch (e) { setError(sentence(e)); } finally { setBusy(false); }
	}

	const status = settings?.status ?? null;
	const mode = settings?.server && settings.model
		? (japanese ? `検索方法：キーワード + 埋め込み（${settings.server} の ${settings.model}）` : `Search: keywords + embeddings (${settings.model} on ${settings.server})`)
		: t("Search: keywords only");
	const changed = settings !== null && (server !== settings.server || (server !== "" && model.trim() !== settings.model));

	return <div className="agents-knowledge-settings">
		<div className="agents-row">
			<span className="small muted">{mode}</span>
			<button type="button" className="btn btn-ghost small" aria-expanded={open} onClick={() => setOpen(!open)}>{t("Search settings")}</button>
		</div>
		{status && (status.running || status.error || status.embedded < status.total) && !open
			&& <div className={`small ${status.error ? "tone-bad" : "muted"}`} role="status">{status.error ? tMessage(status.error) : embedStatusText(status)}</div>}
		{open && <div className="agents-form">
			<label className="field">{t("Embedding server")}
				<select className="input" value={server} disabled={busy || settings === null} onChange={(e) => pickServer(e.target.value)}>
					<option value="">{t("Off (keywords only)")}</option>
					{settings?.servers.map((id) => <option key={id} value={id}>{id}</option>)}
				</select>
			</label>
			{server && <label className="field">{t("Embedding model")}
				<input className="input mono" list="knowledge-embed-models" placeholder="nomic-embed-text" value={model} disabled={busy} onChange={(e) => setModel(e.target.value)} />
				<datalist id="knowledge-embed-models">{models.map((m) => <option key={m.id} value={m.id} label={m.embedding ? t("embedding model") : t("chat model")} />)}</datalist>
			</label>}
			{lists && <div className="small muted">{detected.length
				? (japanese ? `検出した埋め込みモデル：${detected.join("、")}` : `Embedding models found: ${detected.join(", ")}`)
				: t("No embedding model found on the configured servers. Search uses keywords until one is available.")}</div>}
			{server && model.trim() && models.some((m) => m.id === model.trim() && !m.embedding) && <div className="small tone-bad">{t("This looks like a chat model. Choose an embedding model.")}</div>}
			{server && unreachable && <div className="small tone-bad">{t("This server could not be reached. Type the model name, or start the server.")}</div>}
			<p className="small muted">{t("When no model is chosen, the first embedding model found on the configured servers is used automatically. Documents are embedded when you add or edit them; choosing another model embeds every document again. If the server is down, search uses keywords.")}</p>
			<div className="agents-row">
				<button type="button" className="btn" disabled={busy || !changed || (server !== "" && !model.trim())} onClick={() => void save()}>{t("Save settings")}</button>
				<button type="button" className="btn" disabled={busy || !status || status.running} onClick={() => void embedAgain()}>{t("Embed again")}</button>
			</div>
			{status && <div className={`small ${status.error ? "tone-bad" : "muted"}`} role="status">{embedStatusText(status)}{status.error ? ` ${tMessage(status.error)}` : ""}</div>}
		</div>}
		{error && <div className="tone-bad small" role="alert">{error}</div>}
		{notice && !error && <div className="small muted" role="status">{notice}</div>}
	</div>;
}
