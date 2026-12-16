import { t } from "./i18n.ts";
// The ⓘ button in the top bar: the settings the chosen server and model run with, in one place.
import { useEffect, useRef, useState } from "react";
import type { ServerInfo } from "../../src/shared/api.ts";

const DEFAULT_CONTEXT_TOKENS = 32768; // src/context.ts: used when neither config.json nor LM Studio gives one

/** Rows for the model info list. The context row follows the order a session uses: config.json, then LM Studio, then the default. */
export function modelInfoRows(server: ServerInfo, model: string, loadedContext: number | undefined): { label: string; value: string }[] {
	const n = (value: number) => value.toLocaleString("en-US");
	const context = server.contextTokens !== undefined ? `${n(server.contextTokens)} (config.json)`
		: loadedContext !== undefined ? `${n(loadedContext)} (loaded in LM Studio)`
		: `${n(DEFAULT_CONTEXT_TOKENS)} (default; set contextTokens)`;
	return [
		{ label: "Server", value: `${server.id} · ${server.baseUrl}` },
		{ label: "Model", value: model || "none loaded" },
		{ label: "Context", value: context },
		{ label: "Temperature", value: server.temperature !== undefined ? String(server.temperature) : "server default" },
		{ label: "Max reply tokens", value: server.maxTokens !== undefined ? n(server.maxTokens) : "server default" },
		...(server.reasoningEffort ? [{ label: "Reasoning effort", value: server.reasoningEffort }] : []),
		...(server.draftModel ? [{ label: "Draft model", value: server.draftModel }] : []),
		...(server.seconds !== undefined ? [{ label: "Step time limit", value: `${n(server.seconds)} s` }] : []),
	];
}

export function ModelInfo({ server, model, loadedContext }: { server: ServerInfo | undefined; model: string; loadedContext: number | undefined }) {
	const [open, setOpen] = useState(false);
	const root = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (!open) return;
		const onDown = (event: MouseEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
		const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
		document.addEventListener("mousedown", onDown);
		document.addEventListener("keydown", onKey);
		return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
	}, [open]);
	if (!server) return null;
	return <div className="model-info" ref={root}>
		<button type="button" className="btn btn-ghost model-info-button" aria-label={t("Model settings")} aria-expanded={open} title={t("Model settings in use")} onClick={() => setOpen(!open)}>ⓘ</button>
		{open && <dl className="model-info-list" aria-label={t("Model settings in use")}>
			{modelInfoRows(server, model, loadedContext).map((row) => <div key={row.label}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}
			<p className="small muted">Change these in config.json, or in config.local.json for this machine.</p>
		</dl>}
	</div>;
}
