import { japanese, t, tMessage, type UiLanguage } from "../i18n.ts";
import { Markdown } from "../markdown.tsx";
import { QuestionCard } from "../QuestionCard.tsx";
import { useState } from "react";
import type { FeedItem, ProposalEvent } from "./reduce.ts";
import { filesAffectedFromTurn, summarizeRestorePreview, checkMark, verificationLabel, verificationTone, walkthroughVerification, type CheckpointInfo, type RestorePreview, type RestorePreviewSummary, type RestoreTarget } from "./safety.ts";
import { canProposeSkill, type LearnedSkillDraft } from "./skill-learn.ts";
import { NetResultCard } from "./NetResultCard.tsx";
import { PlotChart } from "./PlotChart.tsx";
import { useShowVerificationCards, VerificationCard } from "../fpga/VerificationCard.tsx";

interface FeedProps {
	item: FeedItem;
	answer: (id: string, text: string) => Promise<unknown>;
	waiting: boolean;
	idle?: boolean;
	turn?: number;
	loadCheckpoints?: () => Promise<CheckpointInfo[]>;
	previewRestore?: (turn: number) => Promise<RestorePreview>;
	onRestore?: (turn: number, target: RestoreTarget, overwriteConflicts?: string[]) => Promise<void>;
	showPlanActions?: boolean;
	onApprovePlan?: () => Promise<void>;
	onRevisePlan?: () => void;
	onOpenFile?: (path: string) => void;
	onProposeSkill?: (walkthroughId: string, turn: number) => Promise<LearnedSkillDraft>;
	onSaveLearnedSkill?: (draft: LearnedSkillDraft) => Promise<void>;
	onAddToNotes?: (text: string) => void;
	/** REL3-J: review this reply as a plan for a new FPGA Factory chat. */
	onSendToFactory?: (itemId: string) => void;
	onSendToAgent?: (itemId: string) => void;
	/** Setting "Show model thinking": false hides the model's thinking everywhere in the feed. */
	showThinking?: boolean;
	renderMarkdown?: boolean;
	folder?: string;
	wiresharkButton?: boolean;
	taskText?: string;
	/** A command waiting for approval at this step: shown as a card under the step row. */
	commandProposal?: ProposalEvent;
	resolvingCommand?: boolean;
	onResolveCommand?: (proposal: ProposalEvent, accept: boolean) => void | Promise<void>;
}

/** Label of a command approval card. Known labels are translated; host names and other text pass through. */
export function approvalLabel(label: string | undefined, language?: UiLanguage): string {
	return t(label || "Run command", language);
}

export function Feed({
	item,
	answer,
	waiting,
	idle = false,
	turn,
	loadCheckpoints,
	previewRestore,
	onRestore,
	showPlanActions = false,
	onApprovePlan,
	onRevisePlan,
	onOpenFile,
	onProposeSkill,
	onSaveLearnedSkill,
	onAddToNotes,
	onSendToFactory,
	onSendToAgent,
	showThinking = true,
	renderMarkdown = true,
	folder,
	wiresharkButton = true,
	taskText,
	commandProposal,
	resolvingCommand = false,
	onResolveCommand,
}: FeedProps) {
	const [expanded, setExpanded] = useState(false);
	const [restoreOpen, setRestoreOpen] = useState(false);
	const [pendingTarget, setPendingTarget] = useState<RestoreTarget | null>(null);
	const [affected, setAffected] = useState<RestorePreviewSummary | null>(null);
	const [overwriteConflicts, setOverwriteConflicts] = useState<Record<string, boolean>>({});
	const [expandedDiffs, setExpandedDiffs] = useState<Record<string, boolean>>({});
	const [busy, setBusy] = useState(false);
	const [skillDraft, setSkillDraft] = useState<LearnedSkillDraft | null>(null);
	const [skillBusy, setSkillBusy] = useState(false);
	const [skillError, setSkillError] = useState("");
	const [skillSaved, setSkillSaved] = useState(false);
	const showCards = useShowVerificationCards();

	if (item.type === "question") return <div className="work-question"><QuestionCard question={item} disabled={!waiting} answer={(text) => answer(item.id, text)} /></div>;
	if (item.type === "proposal") return null;
	if (item.type === "user") {
		const effectiveTurn = item.turn ?? turn;
		const pickTarget = async (target: RestoreTarget) => {
			if (!effectiveTurn || (!previewRestore && !loadCheckpoints)) return;
			setPendingTarget(target);
			setOverwriteConflicts({});
			setExpandedDiffs({});
			setBusy(true);
			try {
				if (target !== "chat" && previewRestore) {
					const preview = await previewRestore(effectiveTurn);
					setAffected(summarizeRestorePreview(preview));
				} else if (loadCheckpoints) {
					const checkpoints = await loadCheckpoints();
					const basic = filesAffectedFromTurn(checkpoints, effectiveTurn);
					setAffected({
						restore: basic.restorable.map((p) => ({ path: p, action: "restore" })),
						delete: [],
						conflict: [],
						notRestorable: basic.notRestorable.map((p) => ({ path: p, action: "not_restorable" })),
					});
				}
			} finally {
				setBusy(false);
			}
		};
		const confirmRestore = async () => {
			if (!effectiveTurn || !pendingTarget || !onRestore) return;
			setBusy(true);
			try {
				const overwrite = Object.entries(overwriteConflicts).filter(([, v]) => v).map(([p]) => p);
				await onRestore(effectiveTurn, pendingTarget, overwrite);
				setRestoreOpen(false);
				setPendingTarget(null);
				setAffected(null);
				setOverwriteConflicts({});
				setExpandedDiffs({});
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
				}}>{t("Restore…")}</button>
			</div>}
			{restoreOpen && !pendingTarget && <div className="work-restore-menu">
				<button type="button" className="btn" disabled={!idle || busy} onClick={() => void pickTarget("files")}>{t("Restore files")}</button>
				<button type="button" className="btn" disabled={!idle || busy} onClick={() => void pickTarget("chat")}>{t("Restore chat")}</button>
				<button type="button" className="btn" disabled={!idle || busy} onClick={() => void pickTarget("both")}>{t("Restore both")}</button>
			</div>}
			{restoreOpen && pendingTarget && affected && <div className="work-restore-confirm" role="alert">
				<div className="small">{t("Only files the agent wrote are touched; conflicts keep your current file by default.")}</div>
				{pendingTarget !== "chat" && affected.restore.length > 0 && <>
					<div className="small">{t("Restore:")}</div>
					<ul className="work-restore-files mono small">{affected.restore.map((f) => <li key={f.path}>{f.path}</li>)}</ul>
				</>}
				{pendingTarget !== "chat" && affected.delete.length > 0 && <>
					<div className="small">{t("Delete:")}</div>
					<ul className="work-restore-files mono small">{affected.delete.map((f) => <li key={f.path}>{f.path}</li>)}</ul>
				</>}
				{pendingTarget !== "chat" && affected.conflict.length > 0 && <>
					<div className="small tone-warn">{t("Conflicts (current file kept by default):")}</div>
					<ul className="work-restore-files small">{affected.conflict.map((f) => {
						const showDiff = Boolean(expandedDiffs[f.path]);
						const overwrite = Boolean(overwriteConflicts[f.path]);
						return <li key={f.path}>
							<div className="work-actions">
								<span className="mono">{f.path}</span>
								<span className="muted">({f.reason === "unknown" ? "unknown history" : "edited after turn"})</span>
								<label className="check small"><input type="checkbox" checked={overwrite} onChange={(e) => setOverwriteConflicts((prev) => ({ ...prev, [f.path]: e.target.checked }))} />{t("Overwrite")}</label>
								{f.diff && <button type="button" className="btn btn-ghost small" onClick={() => setExpandedDiffs((prev) => ({ ...prev, [f.path]: !showDiff }))}>{showDiff ? "Hide diff" : "Show diff"}</button>}
							</div>
							{showDiff && f.diff && <div className="work-diff mono">
								{f.diff.length > 0 ? f.diff.map((line, idx) => (
									<div key={idx} className={`work-diff-line ${line.kind}`}>
										<span>{line.kind === "add" ? "+" : line.kind === "del" ? "−" : ""}</span>
										<span className="muted">{line.line}</span>
										<span>{line.text || " "}</span>
									</div>
								)) : <div className="muted">{t("No line differences.")}</div>}
							</div>}
						</li>;
					})}</ul>
				</>}
				{pendingTarget !== "chat" && affected.restore.length === 0 && affected.delete.length === 0 && affected.conflict.length === 0 && (
					<div className="small muted">{t("No agent-written files will change.")}</div>
				)}
				{pendingTarget !== "chat" && affected.notRestorable.length > 0 && <div className="small tone-warn">{t("Over 5 MB (not restorable):")} {affected.notRestorable.map((f) => f.path).join(", ")}</div>}
				<div className="work-actions">
					<button type="button" className="btn btn-primary" disabled={busy || !idle} onClick={() => void confirmRestore()}>{t("Confirm")}</button>
					<button type="button" className="btn btn-ghost" disabled={busy} onClick={() => { setPendingTarget(null); setAffected(null); setOverwriteConflicts({}); setExpandedDiffs({}); setRestoreOpen(false); }}>{t("Cancel")}</button>
				</div>
			</div>}
		</div>;
	}
	if (item.type === "agent") {
		return <div className="work-agent-wrap">
			{showThinking && item.thinking && <details className="work-thinking"><summary>{t("Thinking")}</summary><div className="work-thinking-text">{item.thinking}</div></details>}
			{renderMarkdown ? <Markdown text={item.text} /> : <div className="work-agent">{item.text}</div>}
			{(onAddToNotes || onSendToFactory || onSendToAgent) && item.text.trim() && <div className="work-agent-actions">
				{onAddToNotes && <button type="button" className="btn btn-ghost small" onClick={() => onAddToNotes(item.text)}>{t("+ Notes")}</button>}
				{onSendToFactory && <button type="button" className="btn btn-ghost small" title={t("Review this plan, then open it in a new FPGA Factory chat. Nothing runs until you send it there.")} onClick={() => onSendToFactory(item.id)}>{t("Send plan to Factory")}</button>}
				{onSendToAgent && <button type="button" className="btn btn-ghost small" onClick={() => onSendToAgent(item.id)}>{t("Bring result back to Agent")}</button>}
			</div>}
			{showPlanActions && <div className="work-plan-actions">
				<button type="button" className="btn btn-primary" onClick={() => void onApprovePlan?.()}>{t("Approve and act")}</button>
				<button type="button" className="btn" onClick={() => onRevisePlan?.()}>{t("Revise")}</button>
			</div>}
		</div>;
	}
	if (item.type === "walkthrough") {
		const verification = walkthroughVerification(item);
		const label = t(verificationLabel(item));
		const tone = verificationTone(item);
		const turnStatus = item.verdict && verification !== "not-applicable"
			? { label, tone: tone === "tone-ok" ? "ok" as const : "warn" as const }
			: undefined;
		return <div className="work-walkthrough" aria-label={t("Turn walkthrough")}>
			<div className="small muted">
				{japanese ? `モデル ${item.modelCalls} 回 · ツール ${item.toolCalls} 回` : `${item.modelCalls} model · ${item.toolCalls} tools`} · {item.seconds} s{item.tokensPerSec !== undefined ? ` · ${item.tokensPerSec.toFixed(1)} ~tok/s` : ""}{item.model ? ` · ${item.model}` : ""}
				{item.branch && <> · <span className="pill">{item.branch}</span></>}
			</div>
			{showCards && !item.evidence && verification !== "not-applicable" && <div className={`small ${tone}`}><strong>{label}</strong></div>}
			{item.evidence && <VerificationCard verification={item.evidence} compact {...(turnStatus ? { turnStatus } : {})} />}
			{item.files.length > 0 && <div className="work-walkthrough-files">
				{item.files.map((f) => <div key={f.path} className="work-walkthrough-row">
					<button type="button" className="btn btn-ghost mono small" onClick={() => onOpenFile?.(f.path)}>{f.path}</button>
					<span className="small muted">+{f.added} −{f.removed}</span>
				</div>)}
			</div>}
			{item.checks.length > 0 && <div className="work-walkthrough-checks">
				{item.checks.map((c, idx) => <div key={`${c.tool}:${idx}`} className={`small ${c.passed && !c.ranBeforeLastEdit ? "tone-ok" : "tone-warn"}`}>
					<span>{checkMark(c).symbol} {c.tool}{c.target ? ` (${c.target})` : ""}{c.incomplete && <> <span className="pill warn">{t("not verified")}</span></>}</span>
					{c.ranBeforeLastEdit && <> <span className="pill warn">{t("ran before last edit")}{c.editedAfter ? `: ${c.editedAfter}` : ""}</span></>}
					{!c.passed && !c.incomplete && c.error && <div className="mono">{c.error}</div>}
				</div>)}
			</div>}
			{onProposeSkill && canProposeSkill(item) && !skillDraft && !skillSaved && <div className="work-actions">
				<button type="button" className="btn" disabled={skillBusy} onClick={() => {
					setSkillBusy(true);
					setSkillError("");
					void onProposeSkill(item.id, turn ?? 1).then((draft) => setSkillDraft(draft)).catch((e: unknown) => setSkillError(e instanceof Error ? e.message : String(e))).finally(() => setSkillBusy(false));
				}}>{skillBusy ? t("Drafting skill…") : t("Propose a skill")}</button>
			</div>}
			{skillError && <div className="small tone-bad" role="alert">{skillError}</div>}
			{skillSaved && <div className="small tone-ok">{t("Saved skill (turned off on Agents screen).")}</div>}
			{skillDraft && <form className="work-restore-confirm" onSubmit={(e) => {
				e.preventDefault();
				if (!onSaveLearnedSkill) return;
				setSkillBusy(true);
				setSkillError("");
				void onSaveLearnedSkill(skillDraft).then(() => { setSkillDraft(null); setSkillSaved(true); }).catch((err: unknown) => setSkillError(err instanceof Error ? err.message : String(err))).finally(() => setSkillBusy(false));
			}}>
				<label className="field">{t("Name")}<input className="input mono" required value={skillDraft.name} onChange={(e) => setSkillDraft({ ...skillDraft, name: e.target.value })} /></label>
				<label className="field">{t("Description")}<input className="input" required value={skillDraft.description} onChange={(e) => setSkillDraft({ ...skillDraft, description: e.target.value })} /></label>
				<label className="field">{t("Rule")}<textarea className="input mono" rows={5} required value={skillDraft.text} onChange={(e) => setSkillDraft({ ...skillDraft, text: e.target.value })} /></label>
				<div className="work-actions">
					<button type="submit" className="btn btn-primary" disabled={skillBusy}>{t("Save")}</button>
					<button type="button" className="btn btn-ghost" disabled={skillBusy} onClick={() => setSkillDraft(null)}>{t("Discard")}</button>
				</div>
			</form>}
		</div>;
	}
	if (item.type === "note") {
		if (item.details) {
			return <details className="work-thinking"><summary className={`small ${item.tone === "bad" ? "tone-bad" : "muted"}`}>{tMessage(item.text)}</summary><div className="work-thinking-text">{item.details}</div></details>;
		}
		return <div className={`small ${item.tone === "bad" ? "tone-bad" : "muted"}`}>{tMessage(item.text)}</div>;
	}
	const engineering = item.buildEvidence?.status;
	const status = engineering ? `verification ${engineering}` : item.status === "running" ? "running…" : item.status === "waiting" ? "waiting for you" : item.status;
	const tone = engineering ? engineering === "passed" ? "tone-ok" : engineering === "failed" ? "tone-bad" : "tone-warn" : item.status === "ok" ? "tone-ok" : ["running", "waiting"].includes(item.status) ? "tone-warn" : "tone-bad";
	return <div className="work-step">
		<button type="button" className="btn btn-ghost work-step-button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
			<span className={tone} title={status} aria-label={status} role="img">{engineering ? engineering === "passed" ? "✓" : engineering === "failed" ? "×" : "◷" : item.status === "ok" ? "✓" : item.status === "running" ? "●" : item.status === "waiting" ? "◷" : "×"}</span>
			<span className="mono work-tool">{item.tool}</span><span className="work-target" title={item.target}>{item.target}</span>
		</button>
		{commandProposal && <div className="work-approval" role="group" aria-label={t("Approve command")}>
			<span className="work-approval-label">{approvalLabel(commandProposal.label)}</span>
			<code className="mono work-approval-command">{commandProposal.command ?? commandProposal.path}</code>
			<div className="work-actions">
				<button type="button" className="btn btn-primary small" disabled={resolvingCommand} onClick={() => void onResolveCommand?.(commandProposal, true)}>{t("Run")}</button>
				<button type="button" className="btn small" disabled={resolvingCommand} onClick={() => void onResolveCommand?.(commandProposal, false)}>{t("Skip")}</button>
			</div>
		</div>}
		{item.tool === "wave_find" && item.status === "ok" && /^.+\.vcd#t=[\d.]+(?:\r?\n|$)/i.test(item.result) && <button className="btn small" onClick={()=>onOpenFile?.(item.result.split(/\r?\n/)[0]!)}>{t("Open at")} {item.result.split("#t=")[1]?.split(/\s/)[0]}</button>}
		{item.tool === "propose_workflow" && item.status === "ok" && item.workflowDraft && (
			<button
				type="button"
				className="btn small"
				onClick={() => {
					window.dispatchEvent(new CustomEvent("ab:open-workflow-draft", { detail: item.workflowDraft }));
					document.querySelector<HTMLButtonElement>('nav[aria-label="Views"] button[aria-label="Workflows"]')?.click();
				}}
			>
				Draft ready — open in Workflows
			</button>
		)}
		{["error", "rejected", "blocked"].includes(item.status) && item.result && <div className="small tone-bad">{item.result.split(/\r?\n/)[0]}</div>}
		{item.plotData && <PlotChart data={item.plotData} folder={folder} onOpenFile={onOpenFile} />}
		{item.netResult && <NetResultCard result={item.netResult} folder={folder} task={taskText} wiresharkButton={wiresharkButton} onOpenFile={onOpenFile} />}
		{expanded && <div className="work-step-detail">
			{showThinking && <><div className="label">{t("What the model thought")}</div><div className="work-block">{item.thinking || "Nothing recorded."}</div></>}
			<div className="label">{t("Tool call it made")}</div><pre className="work-block mono">{item.call}</pre>
			<div className="label">{t("Result it got back")}</div><pre className="work-block mono">{item.result}</pre>
		</div>}
	</div>;
}
