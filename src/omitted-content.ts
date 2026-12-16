/** Context metadata, never executable replacement text. Shared by trimming and file tools. */
export const OMITTED_FILE_CONTENT = "(file text omitted; the current file is on disk)";

/** Reject a copied metadata line, including when surrounded by otherwise valid statements. */
export function omittedContentRefusal(content: unknown, file: string, replacement = "complete file contents"): string | undefined {
	if (typeof content !== "string" || !content.split(/\r\n?|\n/).some(line => line.trim() === OMITTED_FILE_CONTENT)) return undefined;
	return `That is a placeholder from an earlier call, not file text. Read ${file} and send the ${replacement}.`;
}
