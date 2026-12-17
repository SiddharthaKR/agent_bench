import { t } from "../i18n.ts";

export type Effort = "" | "low" | "medium" | "high" | "xhigh";
const OPTIONS: [Effort, string][] = [["", "Default"], ["low", "Low"], ["medium", "Medium"], ["high", "High"], ["xhigh", "XHigh"]];

/** Per-session reasoning effort. Default sends nothing extra, so the server's own config applies. */
export function EffortSelect({ value, onChange }: { value: Effort; onChange: (value: Effort) => void }) {
	return <select className="btn" aria-label={t("Reasoning effort")} title={t("Reasoning effort")} value={value} onChange={(event) => onChange(event.target.value as Effort)}>
		{OPTIONS.map(([id, label]) => <option key={id} value={id}>{t(label)}</option>)}
	</select>;
}
