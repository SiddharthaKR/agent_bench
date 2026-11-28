import { QuestionCard } from "../QuestionCard.tsx";
import { useState } from "react";
import type { FeedItem } from "./reduce.ts";
import { filesAffectedFromTurn, type CheckpointInfo, type RestoreTarget } from "./safety.ts";

interface FeedProps {
	item: FeedItem;
	answer: (id: string, text: string) => Promise<unknown>;
	waiting: boolean;
	idle?: boolean;
	turn?: number;
	loadCheckpoints?: () => Promise<CheckpointInfo[]>;
	onRestore?: (turn: number, target: RestoreTarget) => Promise<void>;
	showPlanActions?: boolean;
	onApprovePlan?: () => Promise<void>;
	onRevisePlan?: () => void;
	onOpenFile?: (path: string) => void;
}

export function Feed({
	item,
	answer,
	waiting,
	idle = false,
	turn,
	loadCheckpoints,
	onRestore,
	showPlanActions = false,
	onApprovePlan,
	onRevisePlan,
	onOpenFile,
}: FeedProps) {
	const [expanded, setExpanded] = useState(false);
	const [restoreOpen, setRestoreOpen] = useState(false);
	const [pendingTarget, setPendingTarget] = useState<RestoreTarget | null>(null);
	const [affected, setAffected] = useState<{ restorable: string[]; notRestorable: string[] } | null>(null);
	const [busy, setBusy] = useState(false);

	if (item.type === "question") return <QuestionCard question={item} disabled={!waiting} answer={(text) => answer(item.id, text)} />;
	if (item.type === "proposal") return null;
	if (item.type === "user") {
		const effectiveTurn = item.turn ?? turn;
		const pickTarget = async (target: RestoreTarget) => {
			if (!effectiveTurn || !loadCheckpoints) return;
			setPendingTarget(target);
			setBusy(true);
			try {
				const checkpoints = await loadCheckpoints();
				setAffected(filesAffectedFromTurn(checkpoints, effectiveTurn));
			} finally {
				setBusy(false);
			}
		};
		const confirmRestore = async () => {
			if (!effectiveTurn || !pendingTarget || !onRestore) return;
			setBusy(true);
			try {
				await onRestore(effectiveTurn, pendingTarget);
				setRestoreOpen(false);
				setPendingTarget(null);
				setAffected(null);
			} finally {
				setBusy(false);
			}
		};
		return <div className="work-user-wrap">
			<div className="work-user">{item.text}</div>
			{effectiveTurn !== undefined && onRestore && <div className="work-user-actions">
				<button type="button" className="btn btn-ghost small" disabled={!idle} onClick={() => {
					setRestoreOpen((v) => !v);
					setPendingTarget(null);
					setAffected(null);
				}}>Restore…</button>
			</div>}
			{restoreOpen && !pendingTarget && <div className="work-restore-menu">
				<button type="button" className="btn" disabled={!idle || busy} onClick={() => void pickTarget("files")}>Restore files</button>
				<button type="button" className="btn" disabled={!idle || busy} onClick={() => void pickTarget("chat")}>Restore chat</button>
				<button type="button" className="btn" disabled={!idle || busy} onClick={() => void pickTarget("both")}>Restore both</button>
			</div>}
			{restoreOpen && pendingTarget && affected && <div className="work-restore-confirm" role="alert">
				<div className="small">Only files the agent wrote are touched; your own edits to other files are never changed.</div>
				{pendingTarget !== "chat" && (affected.restorable.length > 0
					? <ul className="work-restore-files mono small">{affected.restorable.map((p) => <li key={p}>{p}</li>)}</ul>
					: <div className="small muted">No agent-written files will change.</div>)}
				{pendingTarget !== "chat" && affected.notRestorable.length > 0 && <div className="small tone-warn">Over 5 MB (not restorable): {affected.notRestorable.join(", ")}</div>}
				<div className="work-actions">
					<button type="button" className="btn btn-primary" disabled={busy || !idle} onClick={() => void confirmRestore()}>Confirm</button>
					<button type="button" className="btn btn-ghost" disabled={busy} onClick={() => { setPendingTarget(null); setAffected(null); setRestoreOpen(false); }}>Cancel</button>
				</div>
			</div>}
		</div>;
	}
	if (item.type === "agent") {
		return <div className="work-agent-wrap">
			<div className="work-agent">{item.text}</div>
			{showPlanActions && <div className="work-plan-actions">
				<button type="button" className="btn btn-primary" onClick={() => void onApprovePlan?.()}>Approve and act</button>
				<button type="button" className="btn" onClick={() => onRevisePlan?.()}>Revise</button>
			</div>}
		</div>;
	}
	if (item.type === "walkthrough") {
		return <div className="work-walkthrough" aria-label="Turn walkthrough">
			<div className="small muted">
				{item.modelCalls} model · {item.toolCalls} tools · {item.seconds} s{item.tokensPerSec !== undefined ? ` · ${item.tokensPerSec.toFixed(1)} ~tok/s` : ""}
			</div>
			{item.files.length > 0 && <div className="work-walkthrough-files">
				{item.files.map((f) => <div key={f.path} className="work-walkthrough-row">
					<button type="button" className="btn btn-ghost mono small" onClick={() => onOpenFile?.(f.path)}>{f.path}</button>
					<span className="small muted">+{f.added} −{f.removed}</span>
				</div>)}
			</div>}
			{item.checks.length > 0 && <div className="work-walkthrough-checks">
				{item.checks.map((c, idx) => <div key={`${c.tool}:${idx}`} className={`small ${c.passed ? "tone-ok" : "tone-warn"}`}>
					<span>{c.passed ? "✓" : "×"} {c.tool}{c.target ? ` (${c.target})` : ""}</span>
					{!c.passed && c.error && <div className="mono">{c.error}</div>}
				</div>)}
			</div>}
		</div>;
	}
	if (item.type === "note") return <div className={`small ${item.tone === "bad" ? "tone-bad" : "muted"}`}>{item.text}</div>;
	const status = item.status === "running" ? "running…" : item.status === "waiting" ? "waiting for you" : item.status;
	const tone = item.status === "ok" ? "tone-ok" : ["running", "waiting"].includes(item.status) ? "tone-warn" : "tone-bad";
	return <div className="work-step">
		<button type="button" className="btn btn-ghost work-step-button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
			<span className={tone} title={status} aria-label={status} role="img">{item.status === "ok" ? "✓" : item.status === "running" ? "●" : item.status === "waiting" ? "◷" : "×"}</span>
			<span className="mono work-tool">{item.tool}</span><span className="work-target" title={item.target}>{item.target}</span>
		</button>
		{["error", "rejected", "blocked"].includes(item.status) && item.result && <div className="small tone-bad">{item.result.split(/\r?\n/)[0]}</div>}
		{expanded && <div className="work-step-detail">
			<div className="label">What the model thought</div><div className="work-block">{item.thinking || "Nothing recorded."}</div>
			<div className="label">Tool call it made</div><pre className="work-block mono">{item.call}</pre>
			<div className="label">Result it got back</div><pre className="work-block mono">{item.result}</pre>
		</div>}
	</div>;
}
