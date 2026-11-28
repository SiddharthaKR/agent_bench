// Copilot-style context chips above the chat box: the open file and, if any, the selected lines.
// On send, the file is named by path (the agent reads it if it needs to, which keeps a local model's
// context small) and the selection is sent as text. × on a chip leaves it out of the next messages.
import { formatSelectionDraft, type EditorSelection } from "./editor-selection.ts";

export interface ChatContext {
	file?: string;
	selection?: EditorSelection;
	/** The selection comes from an unsaved file. */
	unsaved?: boolean;
}

export function withContext(text: string, context: ChatContext): string {
	const parts: string[] = [];
	if (context.file) parts.push(`Current file: ${context.file}`);
	if (context.selection) parts.push(`Selected:\n${formatSelectionDraft(context.selection, context.unsaved ?? false)}`);
	return parts.length ? `${parts.join("\n\n")}\n\n${text}` : text;
}

function range(selection: EditorSelection): string {
	return selection.startLine === selection.endLine ? `${selection.startLine}` : `${selection.startLine}-${selection.endLine}`;
}

export function ContextChips({ file, selection, onRemoveFile, onRemoveSelection }: {
	file?: string;
	selection?: EditorSelection;
	onRemoveFile: () => void;
	onRemoveSelection: () => void;
}) {
	if (!file && !selection) return null;
	return <div className="context-chips" aria-label="Sent with your message">
		{file && <span className="context-chip" title={`The agent is told this file is open: ${file}`}>
			<span aria-hidden="true">📄</span><span className="context-chip-text">{file}</span>
			<button type="button" className="context-chip-x" aria-label="Do not send the current file" onClick={onRemoveFile}>×</button>
		</span>}
		{selection && <span className="context-chip" title="The selected lines are sent as text">
			<span aria-hidden="true">✂</span><span className="context-chip-text">{selection.path}:{range(selection)}</span>
			<button type="button" className="context-chip-x" aria-label="Do not send the selection" onClick={onRemoveSelection}>×</button>
		</span>}
	</div>;
}

/** Identifies one selection, so removing its chip does not hide the next one. */
export function selectionKey(selection: EditorSelection | null): string {
	return selection ? `${selection.path}:${selection.startLine}-${selection.endLine}:${selection.text.length}` : "";
}
