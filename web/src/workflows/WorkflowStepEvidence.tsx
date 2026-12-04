import type { StepRun } from "../../../src/shared/api.ts";

export function WorkflowStepEvidence({ result, folder }: { result: StepRun; folder?: string }) {
	const failure = result.failureEvidence;
	const edits = result.repairEdits;
	const source = failure?.source;
	return <>
		{failure && <div>
			<pre className="mono wf-result wf-result-failed">{failure.message}</pre>
			{source && folder && <button type="button" className="btn small" onClick={() => {
				window.dispatchEvent(new CustomEvent("agent-bench:open-source", { detail: { folder, path: source.path, line: source.line } }));
			}}>Open source · {source.path}:{source.line}</button>}
		</div>}
		{result.text && result.text !== failure?.message && (failure
			? <details><summary className="small">Check output</summary><pre className="mono wf-result">{result.text}</pre></details>
			: <pre className={`mono wf-result ${result.status === "failed" ? "wf-result-failed" : ""}`}>{result.text}</pre>)}
		{!!edits?.length && <details>
			<summary className="small">Repair changes ({edits.length} {edits.length === 1 ? "file" : "files"})</summary>
			{edits.map((edit) => <div key={edit.path}>
				<div className="small mono">{edit.path}</div>
				{edit.lines.length > 0 && <pre className="mono wf-result">{edit.lines.map((line, index) => <span key={index} className={line.kind === "add" ? "tone-ok" : line.kind === "del" ? "tone-bad" : ""}>{line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "} {line.line} {line.text}{"\n"}</span>)}</pre>}
				{edit.previewLimited && <div className="small muted">Preview limited. Open the file in Work to inspect the full change.</div>}
			</div>)}
		</details>}
	</>;
}
