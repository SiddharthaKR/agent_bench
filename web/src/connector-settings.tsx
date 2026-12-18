import { useEffect, useState } from "react";
import { t } from "./i18n.ts";

async function request(endpoint: string, field: string, value?: string): Promise<string> {
	const response = await fetch(endpoint, value === undefined ? undefined : {
		method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ [field]: value }),
	});
	if (!response.ok) throw new Error((await response.json()).error ?? "Connector settings could not be loaded.");
	return String((await response.json())[field] ?? "");
}

/** One address saved in config.local.json under connectors; new sessions pick it up. */
function ConnectorUrlField({ id, endpoint, field, label, help, placeholder }: {
	id: string; endpoint: string; field: string; label: string; help: string; placeholder: string;
}) {
	const [saved, setSaved] = useState<string>();
	const [draft, setDraft] = useState("");
	const [busy, setBusy] = useState(false);
	const [message, setMessage] = useState("");
	useEffect(() => {
		let mounted = true;
		request(endpoint, field).then((value) => { if (mounted) { setSaved(value); setDraft(value); } })
			.catch((e: Error) => { if (mounted) setMessage(t(e.message)); });
		return () => { mounted = false; };
	}, [endpoint, field]);

	async function save() {
		setBusy(true);
		setMessage("");
		try {
			const value = await request(endpoint, field, draft);
			setSaved(value);
			setDraft(value);
			setMessage(t("Saved. New chat sessions use this address."));
		} catch (e) { setMessage(t((e as Error).message)); }
		finally { setBusy(false); }
	}

	return <div className="settings-item" style={{ flexDirection: "column", alignItems: "stretch", gap: 4 }} title={t(help)}>
		<label htmlFor={id}>{t(label)}</label>
		<div style={{ display: "flex", gap: 6 }}>
			<input id={id} className="input" type="url" spellCheck={false} placeholder={placeholder} style={{ flex: 1, minWidth: 0 }}
				value={draft} disabled={saved === undefined || busy}
				onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void save(); }} />
			<button type="button" className="btn" disabled={saved === undefined || busy || draft.trim() === saved} onClick={() => void save()}>{t("Save")}</button>
		</div>
		{message && <div role="status">{message}</div>}
	</div>;
}

export function ConnectorSettingsControls() {
	return <>
		<ConnectorUrlField id="searxng-url" endpoint="/api/connectors/searxng" field="url" label="SearXNG URL" placeholder="http://host:8080"
			help="Web search server address. Saved in config.local.json; new chat sessions use it." />
		<ConnectorUrlField id="web-fetch-proxy" endpoint="/api/connectors/web-fetch" field="proxy" label="Proxy for web_fetch" placeholder="http://proxy:3128"
			help="Proxy that web_fetch uses to open web pages. Leave empty to use HTTPS_PROXY, or no proxy. Web search and model servers stay direct." />
	</>;
}
