import { t } from "../i18n.ts";
// Copilot-style context chips above the chat box: the open file, selected lines, and referred sessions.
// On send, the file is named by path (the agent reads it if it needs to, which keeps a local model's
// context small), the selection is sent as text, and referred sessions send their summary once.
import { useEffect, useRef, useState } from "react";
import { formatSelectionDraft, type EditorSelection } from "./editor-selection.ts";

export interface ChatSessionRef {
	id: string;
	title: string;
}

export interface ChatSessionContext {
	title: string;
	summary: string;
}

export interface ChatContext {
	file?: string;
	selection?: EditorSelection;
	/** The selection comes from an unsaved file. */
	unsaved?: boolean;
	sessions?: ChatSessionContext[];
}

export function withContext(text: string, context: ChatContext): string {
	const parts: string[] = [];
	if (context.file) parts.push(`Current file: ${context.file}`);
	if (context.selection) parts.push(`Selected:\n${formatSelectionDraft(context.selection, context.unsaved ?? false)}`);
	for (const session of context.sessions ?? []) {
		parts.push(`Earlier session "${session.title}":\n${session.summary}`);
	}
	return parts.length ? `${parts.join("\n\n")}\n\n${text}` : text;
}

export async function prepareMessageWithSessionChips(
	text: string,
	baseContext: ChatContext,
	chips: readonly ChatSessionRef[],
	fetchSummary: (id: string) => Promise<{ summary: string }>,
	clearChips: () => void,
): Promise<string> {
	if (chips.length === 0) return withContext(text, baseContext);
	const summaries = await Promise.all(
		chips.map(async (chip) => ({ title: chip.title, summary: (await fetchSummary(chip.id)).summary })),
	);
	clearChips();
	return withContext(text, { ...baseContext, sessions: [...(baseContext.sessions ?? []), ...summaries] });
}

function range(selection: EditorSelection): string {
	return selection.startLine === selection.endLine ? `${selection.startLine}` : `${selection.startLine}-${selection.endLine}`;
}

export function ContextChips({
	file,
	selection,
	sessions = [],
	availableSessions = [],
	onOpenSessions,
	onAddSession,
	onRemoveSession,
	onRemoveFile,
	onRemoveSelection,
}: {
	file?: string;
	selection?: EditorSelection;
	sessions?: ChatSessionRef[];
	availableSessions?: ChatSessionRef[];
	onOpenSessions?: () => void;
	onAddSession?: (row: ChatSessionRef) => void;
	onRemoveSession?: (id: string) => void;
	onRemoveFile: () => void;
	onRemoveSelection: () => void;
}) {
	const [open, setOpen] = useState(false);
	const pickerRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		if (!open) return;
		const onDown = (event: MouseEvent) => { if (!pickerRef.current?.contains(event.target as Node)) setOpen(false); };
		const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
		document.addEventListener("mousedown", onDown);
		document.addEventListener("keydown", onKey);
		return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
	}, [open]);

	if (!file && !selection && sessions.length === 0 && !onAddSession) return null;
	const remaining = availableSessions.filter((s) => !sessions.some((chip) => chip.id === s.id));

	return <div className="context-chips" aria-label={t("Sent with your message")}>
		{file && <span className="context-chip" title={`The agent is told this file is open: ${file}`}>
			<span aria-hidden="true">📄</span><span className="context-chip-text">{file}</span>
			<button type="button" className="context-chip-x" aria-label={t("Do not send the current file")} onClick={onRemoveFile}>×</button>
		</span>}
		{selection && <span className="context-chip" title={t("The selected lines are sent as text")}>
			<span aria-hidden="true">✂</span><span className="context-chip-text">{selection.path}:{range(selection)}</span>
			<button type="button" className="context-chip-x" aria-label={t("Do not send the selection")} onClick={onRemoveSelection}>×</button>
		</span>}
		{sessions.map((s) => <span key={s.id} className="context-chip" title={`Earlier session "${s.title}" summary will be sent once`}>
			<span aria-hidden="true">💬</span><span className="context-chip-text">{s.title}</span>
			<button type="button" className="context-chip-x" aria-label={`Remove session ${s.title}`} onClick={() => onRemoveSession?.(s.id)}>×</button>
		</span>)}
		{onAddSession && <div className="context-session-picker" ref={pickerRef}>
			<button type="button" className="btn btn-ghost small" aria-haspopup="listbox" aria-expanded={open} onClick={() => {
				if (!open) onOpenSessions?.();
				setOpen(!open);
			}}>{t("+ Session")}</button>
			{open && <div className="session-picker-list context-session-list" role="listbox" aria-label={t("Refer to session")}>
				{remaining.map((row) => <div key={row.id} className="session-row" role="option" aria-selected={false}>
					<button type="button" className="session-row-title" title={row.title} onClick={() => { setOpen(false); onAddSession(row); }}>{row.title}</button>
				</div>)}
				{remaining.length === 0 && <div className="session-empty small muted">{t("No sessions available.")}</div>}
			</div>}
		</div>}
	</div>;
}

/** Identifies one selection, so removing its chip does not hide the next one. */
export function selectionKey(selection: EditorSelection | null): string {
	return selection ? `${selection.path}:${selection.startLine}-${selection.endLine}:${selection.text.length}` : "";
}
