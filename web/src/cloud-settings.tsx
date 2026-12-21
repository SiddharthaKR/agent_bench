import { useEffect, useState } from "react";
import {
	DEFAULT_REDACTION_CONFIG, REDACTION_KIND_LABELS, type CloudProvider, type CloudSettings,
	type RedactionConfig, type RedactionKind,
} from "../../src/shared/cloud.ts";
import { t } from "./i18n.ts";

async function requestSettings(patch?: Partial<CloudSettings>): Promise<CloudSettings> {
	const response = await fetch("/api/cloud/settings", patch && {
		method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(patch),
	});
	if (!response.ok) throw new Error((await response.json()).error ?? "Cloud settings could not be loaded.");
	return response.json();
}

export function CloudSettingsControls() {
	const [settings, setSettings] = useState<CloudSettings>();
	const [draft, setDraft] = useState<RedactionConfig>();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	useEffect(() => {
		let mounted = true;
		requestSettings().then((value) => { if (mounted) setSettings(value); })
			.catch((e: Error) => { if (mounted) setError(e.message); });
		return () => { mounted = false; };
	}, []);

	async function save(patch: Partial<CloudSettings>) {
		setBusy(true);
		setError("");
		try {
			setSettings(await requestSettings(patch));
			if (patch.redaction) setDraft(undefined);
		} catch (e) { setError((e as Error).message); }
		finally { setBusy(false); }
	}

	const disabled = !settings || busy;
	return <>
		<label className="settings-item">
			<input type="checkbox" checked={settings?.enabled ?? false} disabled={disabled} onChange={(e) => void save({ enabled: e.target.checked })} />
			<span>{t("Cloud helper")}</span>
		</label>
		<label className="settings-item settings-theme">
			<span>{t("Cloud provider")}</span>
			<select className="input" value={settings?.provider ?? "copilot-cli"} disabled={disabled} onChange={(e) => void save({ provider: e.target.value as CloudProvider })}>
				<option value="copilot-cli">Copilot CLI</option>
				<option value="gemini">Gemini</option>
				<option value="github-models">GitHub Models</option>
			</select>
		</label>
		<button type="button" className="btn btn-ghost" disabled={disabled} aria-expanded={!!draft}
			onClick={() => setDraft(draft ? undefined : settings?.redaction)}>{t("Edit redaction list…")}</button>
		{draft && <fieldset disabled={busy} style={{ margin: 4, minWidth: 0 }}>
			<legend>{t("Redaction list")}</legend>
			{(Object.keys(DEFAULT_REDACTION_CONFIG.kinds) as RedactionKind[]).map((kind) =>
				<label key={kind} className="settings-item">
					<input type="checkbox" checked={draft.kinds[kind]} onChange={(e) => setDraft({ ...draft, kinds: { ...draft.kinds, [kind]: e.target.checked } })} />
					{t(REDACTION_KIND_LABELS[kind])}
				</label>)}
			{(["words", "keep"] as const).map((key) => <label key={key} style={{ display: "block", marginBlock: 6 }}>
				{t(key === "words" ? "Confidential words" : "Always keep")} {t("(one per line)")}
				<textarea className="input" rows={3} style={{ width: "100%", boxSizing: "border-box" }} value={draft[key].join("\n")}
					onChange={(e) => setDraft({ ...draft, [key]: e.target.value.split("\n") })} />
			</label>)}
			<button type="button" className="btn" onClick={() => void save({ redaction: draft })}>{t("Save")}</button>
			<button type="button" className="btn btn-ghost" onClick={() => setDraft(undefined)}>{t("Cancel")}</button>
		</fieldset>}
		{error && <div role="alert">{error}</div>}
	</>;
}
