export interface TerminalLine {
	stream: "stdout" | "stderr" | "info";
	text: string;
}

export type TerminalEvent =
	| { type: "data"; stream: "stdout" | "stderr"; text: string }
	| { type: "exit"; code: number | null };

const MAX_LINES = 2000;

export function appendTerminalLines(lines: TerminalLine[], stream: TerminalLine["stream"], text: string): TerminalLine[] {
	const parts = text.replace(/\r\n/g, "\n").split("\n");
	if (parts.length > 1 && parts[parts.length - 1] === "") parts.pop();
	const next = [...lines, ...parts.map((line) => ({ stream, text: line }))];
	return next.length > MAX_LINES ? next.slice(next.length - MAX_LINES) : next;
}

export function historyStep(
	history: readonly string[],
	index: number,
	draft: string,
	current: string,
	direction: "up" | "down" = "up",
): { index: number; value: string; draft: string } {
	if (history.length === 0) return { index: -1, value: current, draft };
	if (direction === "up") {
		if (index < 0) {
			const nextIndex = history.length - 1;
			return { index: nextIndex, value: history[nextIndex]!, draft: current };
		}
		const nextIndex = Math.max(0, index - 1);
		return { index: nextIndex, value: history[nextIndex]!, draft };
	}
	if (index < 0) return { index: -1, value: current, draft };
	if (index >= history.length - 1) return { index: -1, value: draft, draft };
	const nextIndex = index + 1;
	return { index: nextIndex, value: history[nextIndex]!, draft };
}

export async function startTerminal(folder: string, command: string): Promise<{ id: string }> {
	const response = await fetch("/api/terminal", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ folder, command }),
	});
	const data = (await response.json().catch(() => ({}))) as { id?: string; error?: string };
	if (!response.ok) throw new Error(data.error ?? `The server answered ${response.status}.`);
	return { id: data.id! };
}

export async function stopTerminal(id: string): Promise<void> {
	const response = await fetch(`/api/terminal/${encodeURIComponent(id)}/stop`, { method: "POST" });
	if (!response.ok) {
		const data = (await response.json().catch(() => ({}))) as { error?: string };
		throw new Error(data.error ?? `The server answered ${response.status}.`);
	}
}

export const terminalEventsUrl = (id: string) => `/api/terminal/${encodeURIComponent(id)}/events`;
