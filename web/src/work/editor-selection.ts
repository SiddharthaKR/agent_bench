export interface EditorSelection {
	path: string;
	startLine: number;
	endLine: number;
	text: string;
}

export interface SelectionDoc {
	lineAt: (pos: number) => { number: number; from: number };
	sliceString: (from: number, to: number) => string;
}

/**
 * Extracts the active selection range and text from an editor document,
 * or returns null when the selection is empty.
 */
export function extractSelection(path: string, doc: SelectionDoc, from: number, to: number): EditorSelection | null {
	if (from === to) return null;
	const start = Math.min(from, to);
	const end = Math.max(from, to);
	const startLine = doc.lineAt(start).number;
	const endLineObj = doc.lineAt(end);
	const endLine = end > start && endLineObj.from === end ? doc.lineAt(end - 1).number : endLineObj.number;
	return {
		path,
		startLine,
		endLine,
		text: doc.sliceString(start, end),
	};
}

function fenceFor(text: string): string {
	let len = 3;
	while (text.includes("`".repeat(len))) len++;
	return "`".repeat(len);
}

/** Formats a code selection as a draft snippet for the Work chat box. */
export function formatSelectionDraft(selection: EditorSelection, unsaved: boolean): string {
	const range = selection.startLine === selection.endLine
		? `${selection.startLine}`
		: `${selection.startLine}-${selection.endLine}`;
	const label = unsaved ? " (unsaved)" : "";
	const fence = fenceFor(selection.text);
	const body = selection.text.replace(/\n$/, "");
	return `${selection.path}:${range}${label}\n${fence}\n${body}\n${fence}`;
}

/** Appends a formatted selection draft to any existing Work chat draft. */
export function appendSelectionDraft(existing: string, selection: EditorSelection, unsaved: boolean): string {
	const snippet = formatSelectionDraft(selection, unsaved);
	return existing.trim() ? `${existing.trimEnd()}\n\n${snippet}\n` : `${snippet}\n`;
}
