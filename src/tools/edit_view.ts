import type { ToolContext } from "../types.ts";

/** What the model has seen of a file since its first replace_lines in this run. Absent for files not yet edited. */
export interface EditView {
	/** Text this tool last wrote; if the file differs on disk, someone else changed it and the view is dropped. */
	text: string;
	/** First line whose number or content may differ from what the model saw. Lines above it are unchanged. */
	dirtyFrom: number;
	/** Line ranges (current numbering, inclusive) the model has seen at or after dirtyFrom. */
	seen: Array<[number, number]>;
	/** The previous successful replace_lines call, to catch exact repeats. */
	last?: { from: number; to: number; body: string };
}

export type EditViews = Map<string, EditView>;

export function viewsOf(ctx: ToolContext): EditViews {
	return (ctx.editViews ??= new Map());
}

function covered(seen: Array<[number, number]>, from: number, to: number): boolean {
	let reach = from;
	for (const [a, b] of [...seen].sort((x, y) => x[0] - y[0])) {
		if (a > reach) break;
		if (b >= reach) reach = b + 1;
		if (reach > to) return true;
	}
	return reach > to;
}

/** Refusal text when replace_lines would use line numbers the model has not seen since an earlier edit, else undefined. */
export function staleRefusal(view: EditView | undefined, rel: string, from: number, to: number, body: string, count: number): string | undefined {
	if (!view) return undefined;
	if (view.last && view.last.from === from && view.last.to === to && view.last.body === body) {
		return `Not applied: this is the same replace_lines call as your last one on ${rel} (lines ${from}-${to}, same text), and it already took effect. ${rel} now has ${count} lines. Read the file again to see what it looks like now before you edit it.`;
	}
	if (to < view.dirtyFrom || covered(view.seen, from, to)) return undefined;
	return `Not applied: an earlier edit in this run changed ${rel}, so lines ${from}-${to} may no longer be the lines you meant. ${rel} now has ${count} lines. Read the file again (read_file with path ${rel}), then repeat the edit with the new line numbers.`;
}

/** Records a successful edit. `shown` is the line range the result echoed, in the new numbering. */
export function recordEdit(ctx: ToolContext, rel: string, text: string, from: number, to: number, body: string, shown: Array<[number, number]>): void {
	const views = viewsOf(ctx);
	const old = views.get(rel);
	const dirtyFrom = Math.min(old?.dirtyFrom ?? Infinity, from);
	// Ranges seen before this edit are only still true above it.
	const kept = (old?.seen ?? []).flatMap(([a, b]): Array<[number, number]> => a < from ? [[a, Math.min(b, from - 1)]] : []);
	views.set(rel, { text, dirtyFrom, seen: [...kept, ...shown], last: { from, to, body } });
}

/** read_file: the model has now seen these lines as they are. */
export function recordRead(ctx: ToolContext, rel: string, text: string, from: number, to: number): void {
	const view = ctx.editViews?.get(rel);
	if (!view) return;
	if (view.text !== text) { ctx.editViews!.delete(rel); return; }
	view.seen.push([from, to]);
	delete view.last;
}
