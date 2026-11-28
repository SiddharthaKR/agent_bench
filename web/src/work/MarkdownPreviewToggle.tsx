export function MarkdownPreviewToggle({ path, preview, onToggle }: {
	path: string;
	preview: boolean;
	onToggle: () => void;
}) {
	if (!/\.(md|markdown)$/i.test(path)) return null;
	return <button type="button" className="btn small" onClick={onToggle}>{preview ? "Source" : "Preview"}</button>;
}
