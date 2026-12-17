import { t } from "../i18n.ts";
// The session picker in Agent chat: a button showing the current session that opens a list.
// Each row has its own rename (✎) and delete (🗑) buttons, like a chat history list.
import { useEffect, useRef, useState } from "react";
import type { SessionInfo } from "./sessions.ts";

type Row = Pick<SessionInfo, "id" | "title">;

export function SessionPicker({ sessions, activeId, initiallyOpen = false, onOpen, onSelect, onContinue, onRename, onDelete }: {
	sessions: Row[];
	activeId: string | undefined;
	/** For tests: render the list already open. */
	initiallyOpen?: boolean;
	/** Called when the list opens, so the caller can refresh it. */
	onOpen: () => void;
	/** "" starts a new session. */
	onSelect: (id: string) => void;
	onContinue?: (row: Row) => void;
	onRename: (row: Row) => void;
	onDelete: (row: Row) => void;
}) {
	const [open, setOpen] = useState(initiallyOpen);
	const root = useRef<HTMLDivElement>(null);
	const current = sessions.find((s) => s.id === activeId);

	// Close on a click outside or Escape.
	useEffect(() => {
		if (!open) return;
		const onDown = (event: MouseEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
		const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
		document.addEventListener("mousedown", onDown);
		document.addEventListener("keydown", onKey);
		return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
	}, [open]);

	const choose = (id: string) => { setOpen(false); onSelect(id); };

	return <div className="session-picker" ref={root}>
		<button type="button" className="input session-picker-button" aria-label={t("Session")} aria-haspopup="listbox" aria-expanded={open}
			onClick={() => { if (!open) onOpen(); setOpen(!open); }}>
			<span className="session-picker-title">{current?.title ?? t("New session")}</span>
			<span aria-hidden="true">▾</span>
		</button>
		{open && <div className="session-picker-list" role="listbox" aria-label={t("Sessions")}>
			<button type="button" className="session-row session-new" onClick={() => choose("")}>{t("+ New session")}</button>
			{sessions.map((row) => <div key={row.id} className="session-row" role="option" aria-selected={row.id === activeId}>
				<button type="button" className="session-row-title" title={row.title} onClick={() => choose(row.id)}>{row.title}</button>
				{onContinue && <button type="button" className="session-row-action" aria-label={`Continue from ${row.title}`} title={t("Continue from this session")} onClick={() => { setOpen(false); onContinue(row); }}>↪</button>}
				<button type="button" className="session-row-action" aria-label={`Rename ${row.title}`} title={t("Rename")} onClick={() => { setOpen(false); onRename(row); }}>✎</button>
				<button type="button" className="session-row-action session-row-delete" aria-label={`Delete ${row.title}`} title={t("Delete")} onClick={() => { setOpen(false); onDelete(row); }}>🗑</button>
			</div>)}
			{sessions.length === 0 && <div className="session-empty small muted">{t("No saved sessions yet.")}</div>}
		</div>}
	</div>;
}
