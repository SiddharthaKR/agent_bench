import { useState } from "react";
import type { GraphAttempt } from "./graph-evidence.ts";
import { stepStatus } from "./logic.ts";
import { WorkflowStepEvidence } from "./WorkflowStepEvidence.tsx";

function attemptStatus(attempt: GraphAttempt) {
	return attempt.interrupted ? { text: "Interrupted", tone: "tone-warn" } : stepStatus(attempt.result.status);
}

export function GraphAttemptPanel({ attempts, folder }: { attempts: readonly GraphAttempt[]; folder?: string }) {
	const [selected, setSelected] = useState<number>();
	const attempt = (selected === undefined ? undefined : attempts[selected]) ?? attempts.at(-1);
	if (!attempt) return <p className="small muted">No attempt evidence recorded for this step.</p>;
	const { result, lastLine } = attempt;
	const status = attemptStatus(attempt);
	const finished = result.status === "passed" || result.status === "failed";
	return <div className="wf-step-body">
		{attempts.length > 1 && <label className="wf-row">Attempt
			<select className="input" value={selected !== undefined && attempts[selected] ? selected : "latest"} onChange={(event) => setSelected(event.target.value === "latest" ? undefined : Number(event.target.value))}>
				<option value="latest">Latest</option>
				{attempts.map((item, index) => <option value={index} key={index}>Attempt {index + 1} · Round {item.result.round} · {attemptStatus(item).text}</option>)}
			</select>
		</label>}
		<div className="wf-row small">
			<span className={status.tone}>{status.text}</span>
			<span className="muted">Round {result.round}</span>
			{finished && <span className="muted">{result.ms < 1000 ? `${result.ms} ms` : `${(result.ms / 1000).toFixed(2)} s`}</span>}
		</div>
		{(result.server || result.model) && <div className="small muted mono">{[result.server, result.model].filter(Boolean).join(" · ")}</div>}
		<WorkflowStepEvidence result={result} folder={folder} />
		{lastLine && <div className="small muted wf-live">Last progress · {lastLine}</div>}
	</div>;
}
