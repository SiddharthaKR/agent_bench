import { useEffect, useState, type RefObject } from "react";
import { TUTORIAL_STEPS, type TutorialStep } from "./tutorial.ts";
import "../guide/guide.css";

/**
 * The Workflow tutorial card. Next runs the next step's action (make the example project, create the
 * workflow, fill one part...) through `perform`, then shows that step. Close stops; what was made stays.
 */
export function TutorialTour({ perform, onClose, rootRef }: { perform: (step: TutorialStep) => Promise<void>; onClose: () => void; rootRef: RefObject<HTMLElement | null> }) {
	const [index, setIndex] = useState(0);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const step = TUTORIAL_STEPS[index]!;
	const last = index === TUTORIAL_STEPS.length - 1;

	useEffect(() => {
		if (!step.target) return;
		const target = rootRef.current?.querySelector<HTMLElement>(`[data-tutorial-target="${step.target}"]`);
		if (!target) return;
		target.dataset.tutorialHighlight = "true";
		target.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "center", inline: "nearest" });
		return () => { delete target.dataset.tutorialHighlight; };
	}, [rootRef, step]);

	const next = async () => {
		if (last) return onClose();
		const upcoming = TUTORIAL_STEPS[index + 1]!;
		setBusy(true);
		setError("");
		try {
			await perform(upcoming);
			setIndex(index + 1);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	};

	return <div className="guide-tour card" role="dialog" aria-label="Workflow tutorial">
		<div className="guide-head">
			<strong>{step.title}</strong>
			<span className="muted">{index + 1} of {TUTORIAL_STEPS.length}</span>
		</div>
		<p>{step.body}</p>
		{error && <p className="tone-bad small" role="alert">{error}</p>}
		<div className="guide-actions">
			<button type="button" className="btn btn-ghost small" onClick={onClose}>Close</button>
			<div className="spacer" />
			<button type="button" className="btn btn-primary small" disabled={busy} onClick={() => void next()}>{busy ? "Working…" : last ? "Done" : index === 0 ? "Start" : "Next"}</button>
		</div>
	</div>;
}
