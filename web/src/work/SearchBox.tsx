import { t } from "../i18n.ts";
import { useMemo, useState, type RefObject } from "react";

export interface SearchMatch {
	file: string;
	line: number;
	text: string;
}

interface SearchBoxProps {
	folder: string;
	inputRef: RefObject<HTMLInputElement | null>;
	onOpenFile: (path: string, line: number) => void;
	onError: (error: unknown) => void;
}

export function SearchBox(props: SearchBoxProps) {
	const [query, setQuery] = useState("");
	const [regex, setRegex] = useState(false);
	const [matches, setMatches] = useState<SearchMatch[] | null>(null);
	const [searching, setSearching] = useState(false);

	const runSearch = async () => {
		const q = query.trim();
		if (!q) { setMatches(null); return; }
		setSearching(true);
		try {
			const params = new URLSearchParams({ folder: props.folder, q, regex: String(regex) });
			const res = await fetch(`/api/search?${params}`);
			const data = await res.json();
			if (!res.ok) throw new Error((data as { error?: string }).error ?? `Search failed (${res.status}).`);
			setMatches(data as SearchMatch[]);
		} catch (error) {
			props.onError(error);
		} finally {
			setSearching(false);
		}
	};

	const grouped = useMemo(() => {
		if (!matches) return [];
		const map = new Map<string, SearchMatch[]>();
		for (const m of matches) {
			const list = map.get(m.file) ?? [];
			list.push(m);
			map.set(m.file, list);
		}
		return [...map.entries()];
	}, [matches]);

	return <div className="work-search">
		<form className="work-search-form" onSubmit={(event) => { event.preventDefault(); void runSearch(); }}>
			<input
				ref={props.inputRef}
				className="input"
				aria-label={t("Find in files")}
				placeholder={t("Find in files")}
				title={t("Find in files (Ctrl+Shift+F)")}
				value={query}
				onChange={(event) => {
					setQuery(event.target.value);
					if (!event.target.value.trim()) setMatches(null);
				}}
			/>
			<label className="check small">
				<input type="checkbox" checked={regex} onChange={(event) => setRegex(event.target.checked)} />
				{t("Regex")}
			</label>
			{matches !== null && <button type="button" className="btn btn-ghost small" onClick={() => { setQuery(""); setMatches(null); }}>{t("Clear")}</button>}
		</form>
		{searching && <p className="small muted work-search-status">{t("Searching…")}</p>}
		{matches !== null && !searching && <div className="work-search-results">
			{grouped.length === 0 ? <p className="small muted work-search-status">{t("No matches.")}</p> : <>
				{matches.length >= 500 && <p className="small muted work-search-status">{t("Showing first 500 matches.")}</p>}
				{grouped.map(([file, rows]) => <div key={file} className="work-search-group">
					<div className="small muted work-search-file" title={file}>{file} ({rows.length})</div>
					{rows.map((row) => <button key={`${row.file}:${row.line}`} type="button" className="btn btn-ghost work-search-hit" onClick={() => props.onOpenFile(row.file, row.line)}>
						<span className="mono muted">{row.line}</span>
						<span className="mono work-search-line">{row.text}</span>
					</button>)}
				</div>)}
			</>}
		</div>}
	</div>;
}
