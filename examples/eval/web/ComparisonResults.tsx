import { useState } from "react";
import type { EvalProblemState, EvalRunState } from "../src/eval-types.ts";
import { pairedResults, variantLabels } from "./eval-logic.ts";

export function ComparisonResults({ state, focus, onSelect }: {
	state: Pick<EvalRunState, "comparison" | "judges" | "problems">;
	focus?: string;
	onSelect?: (key: string) => void;
}) {
	const [selected, setSelected] = useState("");
	const { comparison, judges, problems } = state;
	const judge = judges[0];
	if (!comparison || !judge) return null;
	const pairs = pairedResults(problems, judge.id, comparison);
	const current = focus ?? selected;
	const focused = problems.find((item) => item.key === current);
	function variantCell(item: EvalProblemState | undefined, label: string) {
		if (!item) return <td />;
		const verdict = item.verdicts[judge!.id];
		const limits = item.evidence?.map(({ context }) => context.limit) ?? [];
		const status = item.status !== "done" ? item.status : limits.includes("time") ? "Timed out" : limits.includes("turns") ? "Turn limit" : "No verdict";
		return <td><button type="button" className="btn btn-ghost wf-eval-variant" aria-pressed={current === item.key} aria-label={`Inspect ${label} ${item.problem}, attempt ${item.attempt}`} onClick={() => {
			if (onSelect) onSelect(item.key);
			else setSelected((previous) => previous === item.key ? "" : item.key);
		}}>
			<span className={verdict === "PASS" ? "tone-ok" : verdict ? "tone-bad" : "muted"}>{verdict ?? status}</span>
			{item.seconds > 0 && <small className="muted"> · {item.seconds.toFixed(1)} s</small>}
		</button></td>;
	}
	return <>
		<div className="small muted">{comparison.label} · Judge: {judge.name} · {problems.filter((item) => item.status === "done").length}/{problems.length} runs finished</div>
		<div className="wf-row small">
			{(["baseline", "candidate"] as const).map((variant) => {
				const reports = problems.filter((item) => item.variant === variant).map((item) => item.verdicts[judge.id]).filter(Boolean);
				return <span key={variant}>{variantLabels[variant]}: {reports.filter((result) => result === "PASS").length}/{reports.length} passed</span>;
			})}
			<span className="muted">{pairs.filter((pair) => pair.change === "Improved").length} improved · {pairs.filter((pair) => pair.change === "Regressed").length} regressed</span>
		</div>
		<div className="wf-eval-table"><table className="wf-eval-pairs">
			<thead><tr><th scope="col">Task</th><th scope="col">Baseline</th><th scope="col">With change</th><th scope="col">Result</th></tr></thead>
			<tbody>{pairs.map((pair) => <tr key={pair.label}><td className="mono small">{pair.label}</td>{variantCell(pair.baseline, "baseline")}{variantCell(pair.candidate, "candidate")}<td>{pair.change}</td></tr>)}</tbody>
		</table></div>
		{focused?.variant && <div className="wf-eval-context">
			<strong>{variantLabels[focused.variant]} · {focused.problem}</strong>
			{(focused.evidence ?? []).filter((item) => item.stepId === comparison.stepId).map(({ round, context }) => <div className="wf-row" key={context.traceDir}>
				<span className="small">Round {round} · {comparison.kind === "mcp"
					? context.mcp?.find((server) => server.name === comparison.label)?.status ?? "MCP excluded"
					: context.reference ? `Received ${context.reference.kind}: ${context.reference.source}`
						: context.skills.find((skill) => skill.name === comparison.label)?.status ?? "Comparison context absent"}</span>
				<button type="button" className="btn btn-ghost small" onClick={() => {
					window.dispatchEvent(new CustomEvent("agent-bench:open-trace", { detail: context.traceDir.split(/[\\/]/).at(-1) }));
				}}>Open trace</button>
			</div>)}
		</div>}
	</>;
}
