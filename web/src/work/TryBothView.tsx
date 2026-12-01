import { useEffect, useState } from "react";
import { parseUnifiedDiff } from "./git.ts";
import { discardTryBothRun, fetchTryBoth, keepTryBothChoice, type TryBothChange, type TryBothStateResponse } from "./try-both.ts";
import type { WalkthroughItem } from "./safety.ts";
import type { SessionEvent } from "../../../src/shared/api.ts";
import { walkthroughVerification } from "./safety.ts";

interface TryBothViewProps {
	id: string;
	onDone: (kept: boolean) => void;
	onError: (error: unknown) => void;
}

function AttemptColumn({ label, server, events, changes }: {
	label: string;
	server: string;
	events: SessionEvent[];
	changes: TryBothChange[];
}) {
	const wt = [...events].reverse().find((e) => (e as { type: string }).type === "walkthrough") as WalkthroughItem | undefined;
	const verification = wt ? walkthroughVerification(wt) : undefined;
	const status = [...events].reverse().find((e): e is Extract<SessionEvent, { type: "status" }> => e.type === "status")?.state ?? "idle";

	return (
		<div className="work-try-col">
			<div className="work-edit-heading">
				<strong>{label}</strong>
				<span className="pill">{server}</span>
				<span className={`pill ${status === "working" ? "warn" : ""}`}>{status === "working" ? "Working…" : "Done"}</span>
			</div>
			{wt && (
				<div className="work-walkthrough">
					<div className="small muted">
						{wt.seconds} s{wt.tokensPerSec !== undefined ? ` · ${wt.tokensPerSec.toFixed(1)} ~tok/s` : ""} · {wt.toolCalls} tools
					</div>
					<div className={`small ${verification === "passed" || verification === "not-applicable" ? "tone-ok" : "tone-warn"}`}>
						{verification === "passed" ? "Verified" : verification === "failed" ? "Check failed" : verification === "stale" ? "Check is stale" : verification === "not-run" ? "Not verified" : "No code verification needed"}
					</div>
					{wt.checks.length > 0 && (
						<div className="work-walkthrough-checks">
							{wt.checks.map((c, idx) => (
								<div key={idx} className={`small ${c.passed && !c.ranBeforeLastEdit ? "tone-ok" : "tone-warn"}`}>
									{c.passed ? "✓" : "×"} {c.tool}{c.target ? ` (${c.target})` : ""}
									{c.ranBeforeLastEdit && <> <span className="pill warn">ran before last edit{c.editedAfter ? `: ${c.editedAfter}` : ""}</span></>}
								</div>
							))}
						</div>
					)}
				</div>
			)}
			<div className="work-try-feed">
				{events.filter((e) => e.type === "agent" || e.type === "note" || e.type === "step").map((e) => {
					if (e.type === "agent") return <div key={e.id} className="work-agent small">{e.text}</div>;
					if (e.type === "note") return <div key={e.id} className={`small ${e.tone === "bad" ? "tone-bad" : "muted"}`}>{e.text}</div>;
					if (e.type === "step") return <div key={e.id} className="small mono muted">{e.status === "ok" ? "✓" : "·"} {e.tool} {e.target}</div>;
					return null;
				})}
			</div>
			<div className="work-try-changes">
				<div className="label">Changed files ({changes.length})</div>
				{changes.map((ch) => (
					<details key={ch.path} className="work-try-diff">
						<summary className="mono small">{ch.kind} {ch.path}</summary>
						<div className="work-git-diff mono">
							{parseUnifiedDiff(ch.diff).map((line, i) => (
								<div key={i} className={`work-diff-line ${line.kind}`}>
									<span>{line.kind === "add" ? "+" : line.kind === "del" ? "−" : ""}</span>
									<span className="muted" />
									<span>{line.text || " "}</span>
								</div>
							))}
						</div>
					</details>
				))}
			</div>
		</div>
	);
}

export function TryBothView({ id, onDone, onError }: TryBothViewProps) {
	const [state, setState] = useState<TryBothStateResponse | null>(null);
	const [busy, setBusy] = useState(false);

	useEffect(() => {
		let cancelled = false;
		let timer: number | undefined;
		const poll = async () => {
			try {
				const next = await fetchTryBoth(id);
				if (cancelled) return;
				setState(next);
				if (!next.done) timer = window.setTimeout(() => void poll(), 500);
			} catch (error) {
				if (!cancelled) onError(error);
			}
		};
		void poll();
		return () => {
			cancelled = true;
			if (timer !== undefined) window.clearTimeout(timer);
		};
	}, [id, onError]);

	const keep = async (choice: "a" | "b") => {
		setBusy(true);
		try {
			await keepTryBothChoice(id, choice);
			onDone(true);
		} catch (error) {
			onError(error);
			setBusy(false);
		}
	};

	const discard = async () => {
		setBusy(true);
		try {
			await discardTryBothRun(id);
			onDone(false);
		} catch (error) {
			onError(error);
			setBusy(false);
		}
	};

	if (!state) return <div className="work-padding muted">Starting both attempts…</div>;

	return (
		<div className="work-try-view">
			<div className="work-edit-heading">
				<strong>Try on both</strong>
				<div className="work-actions" style={{ marginLeft: "auto" }}>
					<button type="button" className="btn btn-primary" disabled={!state.done || busy} onClick={() => void keep("a")}>Keep A</button>
					<button type="button" className="btn btn-primary" disabled={!state.done || busy} onClick={() => void keep("b")}>Keep B</button>
					<button type="button" className="btn btn-danger" disabled={busy} onClick={() => void discard()}>Discard both</button>
				</div>
			</div>
			<div className="work-try-grid">
				<AttemptColumn label="Attempt A" server={state.serverA} events={state.eventsA} changes={state.changesA} />
				<AttemptColumn label="Attempt B" server={state.serverB} events={state.eventsB} changes={state.changesB} />
			</div>
		</div>
	);
}
