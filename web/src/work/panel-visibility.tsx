// Which Work screen panels are open. A closed panel is not drawn; the "Show:" row brings it back.
// The choice is remembered per browser in localStorage ("ab.open.<panel>").
import { useState, type ReactNode } from "react";

export const CLOSABLE_PANELS = {
	folder: "Folder",
	commands: "Project commands",
	search: "Find in files",
	files: "Files",
	changes: "Changes",
	repoMap: "Repo map",
	terminal: "Terminal panel",
	chat: "Agent chat",
	session: "Session picker",
	figures: "Live figures",
	status: "Status row",
} as const;

export type ClosablePanel = keyof typeof CLOSABLE_PANELS;

/** Shorter header text where the full name does not fit a narrow column (the tooltip keeps the full name). */
const SHORT_TITLES: Partial<Record<ClosablePanel, string>> = { commands: "Commands" };
export type PanelsOpen = Record<ClosablePanel, boolean>;

const key = (panel: ClosablePanel) => "ab.open." + panel;

export function readOpen(panel: ClosablePanel, get: (key: string) => string | null): boolean {
	return get(key(panel)) !== "false";
}

export function closedPanels(open: PanelsOpen): ClosablePanel[] {
	return (Object.keys(CLOSABLE_PANELS) as ClosablePanel[]).filter((panel) => !open[panel]);
}

function storageGet(name: string): string | null {
	try { return localStorage.getItem(name); } catch { return null; }
}

export function usePanelsOpen() {
	const [open, setOpenState] = useState<PanelsOpen>(() => {
		const all = {} as PanelsOpen;
		for (const panel of Object.keys(CLOSABLE_PANELS) as ClosablePanel[]) all[panel] = readOpen(panel, storageGet);
		return all;
	});
	const setOpen = (panel: ClosablePanel, value: boolean) => {
		setOpenState((prev) => ({ ...prev, [panel]: value }));
		try { localStorage.setItem(key(panel), String(value)); } catch { /* Storage may be disabled; lasts this visit. */ }
	};
	// Folded sections (VS Code style ▸): still shown, but only their header line. Saved as "ab.fold.<panel>".
	const [folded, setFoldedState] = useState<Partial<Record<ClosablePanel, boolean>>>(() => {
		const all: Partial<Record<ClosablePanel, boolean>> = {};
		for (const panel of Object.keys(CLOSABLE_PANELS) as ClosablePanel[]) all[panel] = storageGet("ab.fold." + panel) === "true";
		return all;
	});
	const toggleFold = (panel: ClosablePanel) => {
		setFoldedState((prev) => {
			const next = !prev[panel];
			try { localStorage.setItem("ab.fold." + panel, String(next)); } catch { /* lasts this visit */ }
			return { ...prev, [panel]: next };
		});
	};
	return { open, setOpen, folded, toggleFold };
}

/**
 * A VS Code style section header: ▾/▸ folds the section to this line, the title is in capitals,
 * `actions` sit on the right before the × that hides the section.
 */
export function SectionHeader({ panel, folded, onToggle, onClose, actions }: {
	panel: ClosablePanel;
	folded: boolean;
	onToggle: () => void;
	onClose: () => void;
	actions?: ReactNode;
}) {
	const name = CLOSABLE_PANELS[panel];
	return <div className="section-header">
		<button type="button" className="section-toggle" aria-expanded={!folded} aria-label={`${folded ? "Expand" : "Collapse"} ${name}`} title={name} onClick={onToggle}>
			<span aria-hidden="true" className="section-chevron">{folded ? "▸" : "▾"}</span>
			<span className="section-title">{SHORT_TITLES[panel] ?? name}</span>
		</button>
		{!folded && actions}
		<PanelClose panel={panel} onClose={onClose} />
	</div>;
}

export function PanelClose({ panel, onClose }: { panel: ClosablePanel; onClose: () => void }) {
	const name = CLOSABLE_PANELS[panel];
	return <button type="button" className="btn btn-ghost small panel-close" aria-label={`Close ${name}`} title={`Close ${name}`} onClick={onClose}>×</button>;
}

/** A part without its own title bar: the × sits in its top-right corner. */
export function Closable({ panel, onClose, className, children }: { panel: ClosablePanel; onClose: () => void; className?: string; children?: ReactNode }) {
	return <div className={`closable ${className ?? ""}`}>
		{children}
		<PanelClose panel={panel} onClose={onClose} />
	</div>;
}

export function ReopenBar({ closed, onOpen }: { closed: ClosablePanel[]; onOpen: (panel: ClosablePanel) => void }) {
	if (closed.length === 0) return null;
	return <div className="work-reopen" aria-label="Closed panels">
		{/* One dropdown, so the row stays a single line however many parts are closed. */}
		<select className="input small work-reopen-select" aria-label="Show a closed panel" value=""
			onChange={(event) => { if (event.target.value) onOpen(event.target.value as ClosablePanel); }}>
			<option value="">Show closed panel ({closed.length})…</option>
			{closed.map((panel) => <option key={panel} value={panel}>{CLOSABLE_PANELS[panel]}</option>)}
		</select>
	</div>;
}
