import { t } from "./i18n.ts";
import { useState } from "react";
import type { UserQuestion } from "../../src/shared/api.ts";

export const ASSUMPTION_ANSWER = "Use your assumption.";
export function answerText(text: string): string | undefined {
	return text.trim() || undefined;
}

export function QuestionCard({ question, answer, disabled = false }: { question: UserQuestion; answer: (text: string) => Promise<unknown>; disabled?: boolean }) {
	const [text, setText] = useState(question.previewText ?? "");
	const [editing, setEditing] = useState(false);
	const [sending, setSending] = useState(false);
	const [error, setError] = useState("");
	async function submit(value: string) {
		const trimmed = answerText(value);
		if (!trimmed || sending || disabled || question.pending === false) return;
		setSending(true);
		try { await answer(trimmed); setError(""); }
		catch (error) { setError(error instanceof Error ? error.message : String(error)); }
		finally { setSending(false); }
	}
	if (question.kind === "cloud_preview") {
		const waiting = question.answer === null && question.pending !== false;
		return <section className="card" aria-label={t("Cloud preview")}>
			<p>{question.question}</p>
			{editing && waiting ? <textarea className="input" aria-label={t("Outgoing text")} value={text} disabled={disabled || sending} onChange={e => setText(e.target.value)} /> : <pre style={{ whiteSpace: "pre-wrap" }}>{question.previewText}</pre>}
			{waiting && <fieldset disabled={disabled || sending}>
				<button className="btn btn-primary" disabled={editing && !text.trim()} onClick={() => void submit(editing ? JSON.stringify({ edit: text }) : "Send")}>{t("Send")}</button>
				{!editing && <button className="btn" onClick={() => setEditing(true)}>{t("Edit")}</button>}
				<button className="btn" onClick={() => void submit("Cancel")}>{t("Cancel")}</button>
			</fieldset>}
			{error && <p role="alert" className="tone-bad">{error}</p>}
		</section>;
	}
	return <section className="card" aria-label={t("Question from agent")}>
		<p>{question.question}</p>
		{question.assumption && <p className="small muted">{t("Assumption:")} {question.assumption}</p>}
		{question.answer !== null ? <p>{t("Answer:")} {question.answer}</p> : question.pending === false ? <p className="muted">{t("No answer.")}</p> : <form onSubmit={(event) => { event.preventDefault(); void submit(text); }}>
			<input className="input" aria-label={t("Answer to agent")} value={text} disabled={disabled || sending} onChange={(event) => setText(event.target.value)} />
			<button className="btn btn-primary" type="submit" disabled={disabled || sending || !answerText(text)}>{t("Answer")}</button>
			<button className="btn" type="button" disabled={disabled || sending} onClick={() => void submit(ASSUMPTION_ANSWER)}>{t("Use the assumption")}</button>
		</form>}
		{error && <p role="alert" className="tone-bad">{error}</p>}
	</section>;
}
