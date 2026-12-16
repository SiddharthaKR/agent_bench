import { t } from "../i18n.ts";
import { useEffect, useRef, useState } from "react";
import { appendNote, archiveNotes, draftNotes, fetchNotes, nextNotesLimit, saveNotes, todayDate } from "./notes.ts";

export function NotesDialog({
	folder,
	server,
	source,
	limit,
	initialDraft,
	initialNotes,
	onRaiseLimit,
	onClose,
	onSaved,
}: {
	folder: string;
	server: string;
	source: string;
	limit: 4000 | 8000 | 16000;
	initialDraft?: string;
	initialNotes?: string;
	onRaiseLimit?: (next: 8000 | 16000) => void;
	onClose: () => void;
	onSaved?: () => void;
}) {
	const [draft, setDraft] = useState(initialDraft ?? "");
	const [currentNotes, setCurrentNotes] = useState(initialNotes ?? "");
	const [hasSavedFile, setHasSavedFile] = useState(Boolean(initialNotes?.trim()));
	const [loading, setLoading] = useState(initialDraft === undefined || initialNotes === undefined);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [trimHint, setTrimHint] = useState(false);
	const currentNotesRef = useRef<HTMLTextAreaElement>(null);

	useEffect(() => {
		if (initialDraft !== undefined && initialNotes !== undefined) return;
		let cancelled = false;
		setLoading(true);
		setError("");
		void Promise.allSettled([
			initialNotes !== undefined ? Promise.resolve(initialNotes) : fetchNotes(folder),
			initialDraft !== undefined ? Promise.resolve(initialDraft) : draftNotes(folder, server, source),
		]).then(([notesRes, draftRes]) => {
			if (cancelled) return;
			const errs: string[] = [];
			if (notesRes.status === "fulfilled") {
				setCurrentNotes(notesRes.value);
				setHasSavedFile(notesRes.value.trim().length > 0);
			} else {
				errs.push(notesRes.reason instanceof Error ? notesRes.reason.message : String(notesRes.reason));
			}
			if (draftRes.status === "fulfilled") {
				setDraft(draftRes.value);
			} else {
				errs.push(draftRes.reason instanceof Error ? draftRes.reason.message : String(draftRes.reason));
			}
			if (errs.length) setError(errs.join(" "));
			setLoading(false);
		});
		return () => { cancelled = true; };
	}, [folder, server, source, initialDraft, initialNotes]);

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape" && !busy) onClose();
		};
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	}, [busy, onClose]);

	const date = todayDate();
	const combined = appendNote(currentNotes, draft, date);
	const totalChars = combined.length;
	const overLimit = totalChars > limit;
	const nextLimit = nextNotesLimit(limit);

	const handleAdd = async () => {
		if (overLimit || !draft.trim()) return;
		setBusy(true);
		setError("");
		try {
			await saveNotes(folder, combined, limit);
			onSaved?.();
			onClose();
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const handleStartNew = async () => {
		if (!draft.trim()) return;
		setBusy(true);
		setError("");
		try {
			if (hasSavedFile) await archiveNotes(folder);
			const fresh = appendNote("", draft, date);
			await saveNotes(folder, fresh, limit);
			onSaved?.();
			onClose();
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	return <div className="notes-backdrop" role="dialog" aria-modal="true" aria-label={t("Add to project notes")}>
		<div className="card notes-dialog">
			<div className="section-header">
				<span className="section-title">{t("Add to project notes")}</span>
				<button type="button" className="btn btn-ghost small" disabled={busy} onClick={onClose} aria-label={t("Close")}>×</button>
			</div>
			{loading && <div className="small muted">{t("Drafting notes…")}</div>}
			<label className="field">
				<span className="label">{t("New note draft")}</span>
				<textarea className="input mono" rows={5} value={draft} disabled={busy} onChange={(e) => setDraft(e.target.value)} />
			</label>
			<label className="field">
				<span className="label">{t("Current notes (.agentbench/NOTES.md)")}</span>
				<textarea ref={currentNotesRef} className="input mono" rows={6} value={currentNotes} disabled={busy} onChange={(e) => { setCurrentNotes(e.target.value); setTrimHint(false); }} />
			</label>
			<div className={`small ${overLimit ? "tone-bad" : "muted"}`}>
				{totalChars} / {limit} {t("characters")}{overLimit ? ` — over the ${limit} character limit.` : ""}
			</div>
			{trimHint && overLimit && <div className="small muted">{t("Edit the current notes box above until it fits, then click Add.")}</div>}
			{overLimit && <div className="work-actions">
				<button type="button" className="btn small" disabled={busy} onClick={() => { setTrimHint(true); currentNotesRef.current?.focus(); }}>{t("Trim")}</button>
				<button type="button" className="btn small" disabled={busy || !draft.trim()} onClick={() => void handleStartNew()}>{t("Start new notes")}</button>
				{nextLimit && onRaiseLimit && <button type="button" className="btn small" disabled={busy} onClick={() => onRaiseLimit(nextLimit)}>Raise the limit ({nextLimit})</button>}
			</div>}
			{error && <div className="small tone-bad" role="alert">{error}</div>}
			<div className="work-actions">
				<button type="button" className="btn btn-primary small" disabled={busy || loading || !draft.trim() || overLimit} onClick={() => void handleAdd()}>{t("Add")}</button>
				<button type="button" className="btn btn-ghost small" disabled={busy} onClick={onClose}>{t("Cancel")}</button>
			</div>
		</div>
	</div>;
}
