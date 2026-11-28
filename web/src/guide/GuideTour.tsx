import { useEffect, useState } from "react";
import { GUIDE_STEPS, type GuideStep } from "./steps.ts";
import "./guide.css";

interface GuideTourProps {
	onClose: () => void;
	/** Switches the app to the screen a step talks about. */
	onView: (view: NonNullable<GuideStep["view"]>) => void;
}

/** A small step-by-step card. Skip or finish closes it; the caller remembers that. */
export function GuideTour({ onClose, onView }: GuideTourProps) {
	const [index, setIndex] = useState(0);
	const step = GUIDE_STEPS[index]!;
	const last = index === GUIDE_STEPS.length - 1;

	useEffect(() => {
		if (step.view) onView(step.view);
	}, [step, onView]);

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [onClose]);

	return (
		<div className="guide-tour card" role="dialog" aria-label="Guide">
			<div className="guide-head">
				<strong>{step.title}</strong>
				<span className="muted">{index + 1} of {GUIDE_STEPS.length}</span>
			</div>
			<p>{step.body}</p>
			<div className="guide-actions">
				<button type="button" className="btn btn-ghost small" onClick={onClose}>Skip</button>
				<div className="spacer" />
				<button type="button" className="btn small" disabled={index === 0} onClick={() => setIndex(index - 1)}>Back</button>
				<button type="button" className="btn btn-primary small" onClick={() => (last ? onClose() : setIndex(index + 1))}>{last ? "Done" : "Next"}</button>
			</div>
		</div>
	);
}
