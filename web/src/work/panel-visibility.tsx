// Which Work screen panels are open. A closed panel is not drawn; the "Show:" row brings it back.
// The choice is remembered per browser in localStorage ("ab.open.<panel>").
import { useState } from "react";

export const CLOSABLE_PANELS = {
	commands: "Project commands",
	changes: "Changes",
	repoMap: "Repo map",
	terminal: "Terminal panel",
	chat: "Agent chat",
} as const;

export type ClosablePanel = keyof typeof CLOSABLE_PANELS;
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
	return { open, setOpen };
}

export function PanelClose({ panel, onClose }: { panel: ClosablePanel; onClose: () => void }) {
	const name = CLOSABLE_PANELS[panel];
	return <button type="button" className="btn btn-ghost small panel-close" aria-label={`Close ${name}`} title={`Close ${name}`} onClick={onClose}>×</button>;
}

export function ReopenBar({ closed, onOpen }: { closed: ClosablePanel[]; onOpen: (panel: ClosablePanel) => void }) {
	if (closed.length === 0) return null;
	return <div className="work-reopen" aria-label="Closed panels">
		<span className="small muted">Show:</span>
		{closed.map((panel) => <button key={panel} type="button" className="btn btn-dashed small" onClick={() => onOpen(panel)}>{CLOSABLE_PANELS[panel]}</button>)}
	</div>;
}
