import type { DiffLine } from "../../../src/shared/api.ts";

export type SessionMode = "act" | "plan";
export type RestoreTarget = "files" | "chat" | "both";
export type RestoreFileAction = "restore" | "delete" | "conflict" | "not_restorable";

export interface RestorePreviewItem {
	path: string;
	action: RestoreFileAction;
	reason?: "modified" | "unknown";
	diff?: DiffLine[];
}

export interface RestorePreview {
	turn: number;
	files: RestorePreviewItem[];
}

export interface RestorePreviewSummary {
	restore: RestorePreviewItem[];
	delete: RestorePreviewItem[];
	conflict: RestorePreviewItem[];
	notRestorable: RestorePreviewItem[];
}

export interface CheckpointFile {
	path: string;
	existed: boolean;
	notRestorable?: boolean;
}

export interface CheckpointInfo {
	turn: number;
	time: string;
	message: string;
	files: CheckpointFile[];
}

import type { TurnVerdict, VerificationSummary } from "../../../src/shared/api.ts";

export interface WalkthroughItem {
	type: "walkthrough";
	id: string;
	branch?: string;
	files: { path: string; added: number; removed: number }[];
	checks: { tool: string; target: string; passed: boolean; incomplete?: boolean; error?: string; ranBeforeLastEdit?: boolean; editedAfter?: string }[];
	verification?: TurnVerdict["state"];
	verdict?: TurnVerdict;
	evidence?: VerificationSummary;
	modelCalls: number;
	toolCalls: number;
	seconds: number;
	tokensPerSec?: number;
	model?: string;
}

/** Reads new walkthrough evidence while keeping older saved sessions truthful. */
// Saved walkthroughs without a `verdict` fall back to their stored verification (old semantics).
export function walkthroughVerification(item: WalkthroughItem): NonNullable<WalkthroughItem["verification"]> {
	if (item.verdict) return item.verdict.state;
	if (item.verification) return item.verification;
	if (item.files.length === 0) return "not-applicable";
	const fresh = item.checks.filter((check) => !check.ranBeforeLastEdit);
	if (fresh.length === 0) return item.checks.length > 0 ? "stale" : "not-run";
	if (fresh.some((check) => !check.passed && !check.incomplete)) return "failed";
	return fresh.some((check) => check.incomplete) ? "incomplete" : "passed";
}

/** One label for the verdict the server computed; older saved sessions fall back to the checks. */
export function verificationLabel(item: WalkthroughItem): string {
	const state = walkthroughVerification(item);
	const verdict = item.verdict;
	if (state === "passed") return "Verified";
	if (state === "incomplete") return verdict?.remaining.length
		? `Partly verified: ${verdict.remaining.join(", ")} not run`
		: "Partly verified: no required checks configured";
	if (state === "failed") return "Check failed";
	if (state === "stale") {
		const file = verdict?.staleAfter ?? item.checks.find((c) => c.editedAfter)?.editedAfter;
		return file ? `Stale: ${file} edited after the last check` : "Stale: edited after the last check";
	}
	if (state === "not-run") return "Not verified";
	return "No code verification needed";
}

/** One mark per check: a check that proved nothing is "not verified", never a failure. */
export function checkMark(check: { passed: boolean; incomplete?: boolean }): { symbol: string; label: string } {
	if (check.incomplete) return { symbol: "?", label: "not verified" };
	return check.passed ? { symbol: "✓", label: "passed" } : { symbol: "×", label: "failed" };
}

/** Green only for a full pass or nothing to check. */
export function verificationTone(item: WalkthroughItem): "tone-ok" | "tone-warn" {
	const state = walkthroughVerification(item);
	return state === "passed" || state === "not-applicable" ? "tone-ok" : "tone-warn";
}

export function filesAffectedFromTurn(
	checkpoints: readonly CheckpointInfo[],
	turn: number,
): { restorable: string[]; notRestorable: string[] } {
	const restorable: string[] = [];
	const notRestorable: string[] = [];
	for (const cp of checkpoints) {
		if (cp.turn < turn) continue;
		for (const file of cp.files) {
			if (file.notRestorable) {
				if (!notRestorable.includes(file.path)) notRestorable.push(file.path);
			} else if (!restorable.includes(file.path)) {
				restorable.push(file.path);
			}
		}
	}
	return { restorable, notRestorable };
}

/** Groups restore preview items by action for display in the confirmation UI. */
export function summarizeRestorePreview(preview: RestorePreview): RestorePreviewSummary {
	const summary: RestorePreviewSummary = { restore: [], delete: [], conflict: [], notRestorable: [] };
	for (const file of preview.files) {
		if (file.action === "restore") summary.restore.push(file);
		else if (file.action === "delete") summary.delete.push(file);
		else if (file.action === "conflict") summary.conflict.push(file);
		else summary.notRestorable.push(file);
	}
	return summary;
}

export async function approvePlan(
	setMode: (mode: SessionMode) => Promise<void>,
	send: (text: string) => Promise<void>,
): Promise<void> {
	await setMode("act");
	await send("Carry out the approved plan above.");
}
