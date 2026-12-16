import { t } from "../i18n.ts";
import { createContext, useContext } from "react";
import type { VerificationCheck, VerificationSummary } from "../../../src/shared/api.ts";

/** The "Verification cards" setting; App provides it. Off: no card anywhere. Defaults to shown outside the app (tests). */
export const ShowVerificationCards = createContext(true);
export const useShowVerificationCards = () => useContext(ShowVerificationCards);

const num = (value: number | undefined, unit = "") => value === undefined ? "unavailable" : `${value}${unit}`;

function detail(check: VerificationCheck): string[] {
	const parts: string[] = [];
	if (check.toolVersion) parts.push(check.toolVersion);
	if (check.timing) parts.push(`WNS ${check.timing.worstSlackNs} ns${check.timing.targetClockNs !== undefined ? ` @ ${check.timing.targetClockNs} ns clock` : ""}`);
	if (check.resources) parts.push(Object.entries(check.resources).map(([k, v]) => `${k.toUpperCase()} ${v}`).join(" "));
	if (check.hls && (check.hls.ii !== undefined || check.hls.latencyCycles !== undefined)) parts.push(`II ${num(check.hls.ii)}, latency ${num(check.hls.latencyCycles, " cycles")}`);
	if (check.hls?.diagnostics?.length) parts.push(`why: ${check.hls.diagnostics.join("; ")}`);
	if (check.firstFailure) parts.push(`first failure: ${check.firstFailure}`);
	if (check.artifacts?.length) parts.push(`artifacts: ${check.artifacts.join(", ")}`);
	return parts;
}

/** Shared FPGA verification evidence summary across Workflows, Work, Trace and Evals. Absent data is never invented. */
export function VerificationCard({ verification, compact = false, turnStatus }: {
	verification: VerificationSummary;
	compact?: boolean;
	turnStatus?: { label: string; tone: "ok" | "warn" };
}) {
	if (!useShowVerificationCards()) return null;
	const tone = verification.overall === "pass" ? "ok" : verification.overall === "fail" ? "bad" : "warn";
	const status = turnStatus ?? (verification.completion
		? { label: verification.completion === "verified" ? "VERIFIED" : "NOT VERIFIED", tone: verification.completion === "verified" ? "ok" : "warn" }
		: { label: verification.overall.toUpperCase(), tone });
	const checks = verification.checks.map((check) => `${check.kind}: ${check.status === "not_run" ? "NOT RUN" : check.status.toUpperCase()}`).join(" · ");
	const details = verification.checks.flatMap((check) => { const d = detail(check); return d.length ? [`${check.name}: ${d.join("; ")}`] : []; });
	const deltas = verification.deltas && Object.entries(verification.deltas).map(([k, v]) => `${k} ${v > 0 ? "+" : ""}${v}`).join(" · ");
	const content = (
		<>
			<div className="wf-row"><strong>{t("Verification")}</strong><span className={`pill ${status.tone}`}>{t(status.label)}</span></div>
			<div className="small mono">{checks || "No command checks recorded."}</div>
			{details.map((line) => <div className="small mono" key={line}>{line}</div>)}
			{deltas && <div className="small mono">vs baseline: {deltas}</div>}
			{verification.latency && <div className="small mono">latency declared {num(verification.latency.declared)} · observed {num(verification.latency.observed)}</div>}
			{verification.changedFiles?.length ? <div className="small muted">changed: {verification.changedFiles.join(", ")}{verification.checkpoint ? ` (checkpoint ${verification.checkpoint})` : ""}</div> : null}
			{verification.reproduction && <div className="small mono">repro: {verification.reproduction}</div>}
			{verification.unverified.length > 0 && <div className="small muted">{verification.unverified.join(" · ")}</div>}
		</>
	);
	return compact
		? <div className="work-verification" aria-label={t("Verification evidence")}>{content}</div>
		: <section className="card" aria-label={t("Verification evidence")}>{content}</section>;
}
