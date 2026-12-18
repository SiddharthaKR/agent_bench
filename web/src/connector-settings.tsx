import { useEffect, useState } from "react";
import { t } from "./i18n.ts";

interface SearxngSettings { enabled: boolean; url?: string }

async function requestSearxng(url?: string): Promise<SearxngSettings> {
	const response = await fetch("/api/connectors/searxng", url === undefined ? undefined : {
		method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ url }),
	});
	if (!response.ok) throw new Error((await response.json()).error ?? "SearXNG settings could not be loaded.");
	return response.json();
}

/** Edits connectors.searxng.url in config.local.json; new sessions pick it up. */
export function SearxngUrlControl() {
	const [saved, setSaved] = useState<string>();
	const [draft, setDraft] = useState("");
	const [busy, setBusy] = useState(false);
	const [message, setMessage] = useState("");
	useEffect(() => {
		let mounted = true;
		requestSearxng().then((value) => { if (mounted) { setSaved(value.url ?? ""); setDraft(value.url ?? ""); } })
			.catch((e: Error) => { if (mounted) setMessage(e.message); });
		return () => { mounted = false; };
	}, []);

	async function save() {
		setBusy(true);
		setMessage("");
		try {
			const value = await requestSearxng(draft);
			setSaved(value.url ?? "");
			setDraft(value.url ?? "");
			setMessage(t("Saved. New chat sessions use this address."));
		} catch (e) { setMessage(t((e as Error).message)); }
		finally { setBusy(false); }
	}

	return <div className="settings-item" style={{ flexDirection: "column", alignItems: "stretch", gap: 4 }}
		title={t("Web search server address. Saved in config.local.json; new chat sessions use it.")}>
		<label htmlFor="searxng-url">{t("SearXNG URL")}</label>
		<div style={{ display: "flex", gap: 6 }}>
			<input id="searxng-url" className="input" type="url" spellCheck={false} placeholder="http://host:8080" style={{ flex: 1, minWidth: 0 }}
				value={draft} disabled={saved === undefined || busy}
				onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void save(); }} />
			<button type="button" className="btn" disabled={saved === undefined || busy || draft.trim() === saved} onClick={() => void save()}>{t("Save")}</button>
		</div>
		{message && <div role="status">{message}</div>}
	</div>;
}
