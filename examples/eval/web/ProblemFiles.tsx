import { useEffect, useState } from "react";
import type { ProblemFile } from "../src/problem-files.ts";
import { evalApi } from "./eval-api.ts";

/** One problem's files from its run folder: what each judge scored, its logs, and the raw reply. Folded until opened; loads only while open. */
export function ProblemFiles({ runId, problem, refreshKey }: { runId: string; problem: string; refreshKey: string }) {
	const [open, setOpen] = useState(false);
	return <details className="evals-files-fold" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
		<summary className="small muted">Files: RTL, judge logs, raw reply</summary>
		{open && <FileViewer runId={runId} problem={problem} refreshKey={refreshKey} />}
	</details>;
}

function FileViewer({ runId, problem, refreshKey }: { runId: string; problem: string; refreshKey: string }) {
	const [files, setFiles] = useState<ProblemFile[]>();
	const [error, setError] = useState("");
	const [chosen, setChosen] = useState("");

	useEffect(() => {
		let active = true;
		evalApi.problemFiles(runId, problem).then((next) => {
			if (!active) return;
			setFiles(next);
			setError("");
		}, (caught: unknown) => { if (active) setError(caught instanceof Error ? caught.message : String(caught)); });
		return () => { active = false; };
	}, [runId, problem, refreshKey]);

	useEffect(() => { setChosen(""); }, [runId, problem]);

	if (error) return <p className="small muted">{error}</p>;
	if (!files) return <p className="small muted">Loading files…</p>;
	if (!files.length) return <p className="small muted">No files yet.</p>;
	const current = files.find((file) => file.path === chosen) ?? files.find((file) => file.label.endsWith(": RTL")) ?? files[0]!;
	return <div className="evals-files">
		<div className="evals-file-tabs" role="tablist" aria-label="Problem files">
			{files.map((file) => <button type="button" role="tab" key={file.path} aria-selected={file.path === current.path} className={`btn ${file.path === current.path ? "btn-primary" : "btn-ghost"}`} onClick={() => setChosen(file.path)}>{file.label}</button>)}
		</div>
		<div className="small muted mono">{current.path}{current.truncated ? " (first 256 KB)" : ""}</div>
		<pre aria-label={current.label}>{current.text || "(empty)"}</pre>
	</div>;
}
