import type { VerificationSummary } from "../../../src/shared/api.ts";

/** Shared FPGA verification evidence summary across Workflows, Work, and Trace. */
export function VerificationCard({ verification, compact = false }: { verification: VerificationSummary; compact?: boolean }) {
	const tone = verification.overall === "pass" ? "ok" : verification.overall === "fail" ? "bad" : "warn";
	const checks = verification.checks.map((check) => `${check.kind}: ${check.status === "not_run" ? "NOT RUN" : check.status.toUpperCase()}`).join(" · ");
	const content = (
		<>
			<div className="wf-row"><strong>Verification</strong><span className={`pill ${tone}`}>{verification.overall.toUpperCase()}</span></div>
			<div className="small mono">{checks || "No command checks recorded."}</div>
			{verification.unverified.length > 0 && <div className="small muted">{verification.unverified.join(" · ")}</div>}
		</>
	);
	return compact
		? <div className="work-verification" aria-label="Verification evidence">{content}</div>
		: <section className="card" aria-label="Verification evidence">{content}</section>;
}
