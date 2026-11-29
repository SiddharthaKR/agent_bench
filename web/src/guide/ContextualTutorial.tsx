import { useEffect, useState, type RefObject } from "react";
import { CONTEXTUAL_TUTORIALS, type ContextualTutorialKind } from "./contextual-tutorials.ts";
import "./guide.css";
import "./contextual-tutorial.css";

export interface ContextualTutorialProps {
	kind: ContextualTutorialKind;
	onClose: () => void;
	rootRef: RefObject<HTMLElement | null>;
	onOpenFile?: (path: string) => Promise<void> | void;
	onPrepareExample?: () => Promise<void> | void;
}

function visible(element: HTMLElement): boolean {
	return element.getClientRects().length > 0 && getComputedStyle(element).visibility !== "hidden";
}

/** A non-blocking, screen-specific tour. It only points to controls; it never performs their actions. */
export default function ContextualTutorial({ kind, onClose, rootRef, onOpenFile, onPrepareExample }: ContextualTutorialProps) {
	const steps = CONTEXTUAL_TUTORIALS[kind];
	const [index, setIndex] = useState(0);
	const [missingTarget, setMissingTarget] = useState(false);
	const [actionBusy, setActionBusy] = useState(false);
	const [actionError, setActionError] = useState("");
	const step = steps[index];
	const last = index === steps.length - 1;

	async function performAction() {
		if (!step?.action || actionBusy) return;
		setActionBusy(true);
		setActionError("");
		try {
			if (step.action === "prepare-example") {
				if (!onPrepareExample) throw new Error("Example preparation is not available.");
				await onPrepareExample();
			} else {
				if (!step.filePath || !onOpenFile) throw new Error("Opening the example file is not available.");
				await onOpenFile(step.filePath);
			}
			setIndex((current) => Math.min(steps.length - 1, current + 1));
		} catch (error) {
			setActionError(error instanceof Error ? error.message : String(error));
		} finally {
			setActionBusy(false);
		}
	}

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [onClose]);

	useEffect(() => {
		setMissingTarget(false);
		if (!step?.target) return;
		let highlighted: HTMLElement | undefined;
		const sync = () => {
			const candidates = [...(rootRef.current?.querySelectorAll<HTMLElement>(`[data-contextual-target="${step.target}"]`) ?? [])];
			const target = candidates.filter(visible).at(-1);
			setMissingTarget(!target);
			if (target === highlighted) return;
			if (highlighted) delete highlighted.dataset.contextualHighlight;
			highlighted = target;
			if (target) {
				delete target.dataset.contextualHighlight;
				target.dataset.contextualHighlight = "true";
				target.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "center", inline: "nearest" });
			}
		};
		sync();
		const observer = rootRef.current ? new MutationObserver(sync) : undefined;
		observer?.observe(rootRef.current!, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "hidden", "data-contextual-target"] });
		return () => {
			observer?.disconnect();
			if (highlighted) delete highlighted.dataset.contextualHighlight;
		};
	}, [rootRef, step]);

	if (!step) return <div className="guide-tour card contextual-tour" role="dialog" aria-label="RTL waveform tutorial">
		<strong>RTL waveform tutorial</strong>
		<p>This tutorial is not available yet.</p>
		<div className="guide-actions"><button type="button" className="btn btn-ghost small" onClick={onClose}>Close</button></div>
	</div>;

	return <div className="guide-tour card contextual-tour" role="dialog" aria-label={kind === "network" ? "Network tutorial" : "RTL waveform tutorial"}>
		<div className="guide-head">
			<strong>{step.title}</strong>
			<span className="muted">{index + 1} of {steps.length}</span>
		</div>
		<p>{step.body}</p>
		{step.code && <pre className="mono contextual-tour-code">{step.code}</pre>}
		{missingTarget && step.whenMissing && <p className="small muted contextual-tour-missing">{step.whenMissing}</p>}
		{actionError && <p className="small tone-bad" role="alert">{actionError}</p>}
		<div className="guide-actions">
			<button type="button" className="btn btn-ghost small" onClick={onClose}>Close</button>
			<div className="spacer" />
			<button type="button" className="btn small" disabled={index === 0 || actionBusy} onClick={() => setIndex((current) => Math.max(0, current - 1))}>Back</button>
			{step.action
				? <button type="button" className="btn btn-primary small" disabled={actionBusy} onClick={() => void performAction()}>{actionBusy ? "Working…" : step.actionLabel ?? "Continue"}</button>
				: <button type="button" className="btn btn-primary small" onClick={() => last ? onClose() : setIndex((current) => current + 1)}>{last ? "Done" : "Next"}</button>}
		</div>
	</div>;
}
