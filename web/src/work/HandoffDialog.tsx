import { t } from "../i18n.ts";
import { useEffect, useState } from "react";

/** REL3-J: review the plan before it opens a new FPGA Factory chat. Nothing runs until the task is sent there. */
export function HandoffDialog({ task: initialTask, findings: initialFindings, returning = false, onOpen, onClose }: {
	task: string;
	findings: string;
	returning?: boolean;
	onOpen: (draft: { task: string; findings: string }) => void;
	onClose: () => void;
}) {
	const [task, setTask] = useState(initialTask);
	const [findings, setFindings] = useState(initialFindings);
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	}, [onClose]);
	const title = returning ? "Bring result back to Agent" : "Send plan to FPGA Factory";
	return <div className="notes-backdrop" role="dialog" aria-modal="true" aria-label={t(title)}>
		<div className="card notes-dialog">
			<div className="section-header">
				<span className="section-title">{t(title)}</span>
				<button type="button" className="btn btn-ghost small" onClick={onClose} aria-label={t("Close")}>×</button>
			</div>
			<div className="small muted">{t(returning ? "Reopens the originating Agent chat with this draft. Nothing is sent until you send it there." : "Opens a new FPGA Factory chat in this project with the task below. Nothing runs until you send it there. This conversation stays as it is.")}</div>
			<label className="field">
				<span className="label">{t(returning ? "Request for FPGA Agent" : "Task for FPGA Factory")}</span>
				<textarea className="input mono" rows={4} value={task} autoFocus onChange={(e) => setTask(e.target.value)} />
			</label>
			<label className="field">
				<span className="label">{t(returning ? "Result (sent as unconfirmed context)" : "Findings (sent as context; Factory checks them)")}</span>
				<textarea className="input mono" rows={8} value={findings} onChange={(e) => setFindings(e.target.value)} />
			</label>
			<div className="work-actions">
				<button type="button" className="btn btn-primary small" disabled={!task.trim()} onClick={() => onOpen({ task, findings })}>{t(returning ? "Open in originating Agent chat" : "Open in new Factory chat")}</button>
				<button type="button" className="btn btn-ghost small" onClick={onClose}>{t("Cancel")}</button>
			</div>
		</div>
	</div>;
}
