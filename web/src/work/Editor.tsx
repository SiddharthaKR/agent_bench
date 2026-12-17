import { useEffect, useRef } from "react";
import { EditorState } from "@codemirror/state";
import { EditorView, keymap, lineNumbers } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { StreamLanguage } from "@codemirror/language";
import { verilog } from "@codemirror/legacy-modes/mode/verilog";
import { python } from "@codemirror/legacy-modes/mode/python";
import { extractSelection, type EditorSelection } from "./editor-selection.ts";
import { editorSearch } from "./editor-search.ts";

interface EditorProps {
	path: string;
	text: string;
	jump?: { line: number; key: number } | null;
	onChange: (text: string) => void;
	onSave: () => void;
	onSelectionChange?: (selection: EditorSelection | null) => void;
}

export function Editor(props: EditorProps) {
	const host = useRef<HTMLDivElement>(null);
	const view = useRef<EditorView | null>(null);
	const callbacks = useRef(props);
	callbacks.current = props;
	useEffect(() => {
		if (!host.current) return;
		const language = /\.(v|sv|vh)$/i.test(props.path) ? StreamLanguage.define(verilog)
			: /\.py$/i.test(props.path) ? StreamLanguage.define(python) : [];
		const editor = new EditorView({
			parent: host.current,
			state: EditorState.create({ doc: callbacks.current.text, extensions: [
				lineNumbers(), history(), language, EditorView.lineWrapping,
				EditorView.contentAttributes.of({ "aria-label": `File contents: ${props.path}` }),
				keymap.of([{ key: "Mod-s", run: () => { callbacks.current.onSave(); return true; } }, ...defaultKeymap, ...historyKeymap]),
				editorSearch(),
				EditorView.updateListener.of((update) => {
					if (update.docChanged) callbacks.current.onChange(update.state.doc.toString());
					if (update.selectionSet || update.docChanged) {
						const { from, to } = update.state.selection.main;
						callbacks.current.onSelectionChange?.(extractSelection(props.path, update.state.doc, from, to));
					}
				}),
				EditorView.theme({
					"&": { height: "100%", backgroundColor: "var(--card)", color: "var(--ink)" },
					".cm-scroller": { overflow: "auto", fontFamily: "var(--mono)" },
					".cm-gutters": { backgroundColor: "var(--bg)", color: "var(--muted)", borderColor: "var(--line)" },
					// CodeMirror's default caret is black, which vanished on the dark theme.
					".cm-content": { caretColor: "var(--tintink)" },
					".cm-cursor, .cm-dropCursor": { borderLeft: "2px solid var(--tintink)" },
					".cm-selectionBackground, &.cm-focused .cm-selectionBackground, .cm-content ::selection": { backgroundColor: "var(--tint)" },
					"&.cm-focused": { outline: "none" },
					".cm-panels": { backgroundColor: "var(--bg)", color: "var(--ink)", borderColor: "var(--line)" },
					".cm-panel.cm-search input, .cm-panel.cm-search button, .cm-panel.cm-gotoLine input": { backgroundColor: "var(--card)", color: "var(--ink)", border: "1px solid var(--line)", backgroundImage: "none" },
					".cm-searchMatch": { backgroundColor: "var(--tint)", outline: "1px solid var(--tintink)" },
					".cm-searchMatch-selected": { backgroundColor: "var(--tintink)", color: "var(--card)" },
					".cm-selectionMatch": { backgroundColor: "var(--tint)" },
				}),
			] }),
		});
		view.current = editor;
		callbacks.current.onSelectionChange?.(null);
		return () => { editor.destroy(); view.current = null; };
	}, [props.path]);
	useEffect(() => {
		const editor = view.current;
		if (editor && editor.state.doc.toString() !== props.text) {
			editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: props.text } });
		}
	}, [props.text]);
	useEffect(() => {
		const editor = view.current;
		if (!editor || !props.jump) return;
		const lineNum = Math.max(1, Math.min(editor.state.doc.lines, props.jump.line));
		const pos = editor.state.doc.line(lineNum).from;
		editor.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: "center" }) });
		editor.focus();
	}, [props.jump, props.path]);
	return <div className="work-editor mono" ref={host} />;
}
