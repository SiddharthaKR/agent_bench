/** Slash commands and answer parsing for the `bench` terminal chat. Pure: no I/O. */

export type Command =
	| { kind: "say"; text: string }
	| { kind: "new" | "plan" | "act" | "compact" | "stop" | "sessions" | "exit" | "help" }
	| { kind: "agent" | "server" | "continue"; choice?: string }
	| { kind: "error"; text: string };

export const COMMAND_HELP = [
	"/new               start a new session",
	"/agent [name]      switch agent (starts a new session)",
	"/server [name]     switch model server (starts a new session)",
	"/plan, /act        plan without editing, or work normally",
	"/compact           shorten the conversation to save context",
	"/stop (or Esc)     stop the current answer",
	"/sessions          list saved sessions in this folder",
	"/continue [n]      open the latest session, or number n from /sessions",
	"/exit              leave; the session stays saved",
];

const NAMES: Record<string, Exclude<Command["kind"], "say" | "error">> = {
	new: "new", agent: "agent", server: "server", plan: "plan", act: "act", compact: "compact",
	stop: "stop", sessions: "sessions", continue: "continue", exit: "exit", quit: "exit", q: "exit", help: "help", "?": "help",
};

/** A line starting with "/" is a command; anything else is a message to the agent. "//" sends a message that starts with "/". */
export function parseCommand(line: string): Command {
	const text = line.trim();
	if (!text.startsWith("/") || text.startsWith("//")) return { kind: "say", text: text.startsWith("//") ? text.slice(1) : text };
	const [word = "", ...rest] = text.slice(1).split(/\s+/);
	const kind = NAMES[word.toLowerCase()];
	if (!kind) return { kind: "error", text: `Unknown command "/${word}". Commands: ${[...new Set(Object.values(NAMES))].map((name) => "/" + name).join(", ")}.` };
	if (kind === "agent" || kind === "server" || kind === "continue") return { kind, choice: rest.join(" ").trim() || undefined };
	return { kind };
}

/** Pick from a list by 1-based number, exact name, or unique name prefix, ignoring case. */
export function pick(choice: string, options: string[], what: string): { ok: true; value: string } | { ok: false; text: string } {
	const number = /^\d+$/.test(choice) ? Number(choice) : 0;
	if (number >= 1 && number <= options.length) return { ok: true, value: options[number - 1]! };
	const lower = choice.toLowerCase();
	const exact = options.find((name) => name.toLowerCase() === lower);
	if (exact) return { ok: true, value: exact };
	const starts = options.filter((name) => name.toLowerCase().startsWith(lower));
	if (starts.length === 1) return { ok: true, value: starts[0]! };
	const list = options.map((name, index) => `${index + 1} ${name}`).join(", ");
	return { ok: false, text: `No ${what} "${choice}". Choose one of: ${list || "(none)"}.` };
}

export type ProposalAnswer = "yes" | "no" | "diff" | "invalid";

export function parseProposalAnswer(text: string): ProposalAnswer {
	const answer = text.trim().toLowerCase();
	if (answer === "y" || answer === "yes") return "yes";
	if (answer === "n" || answer === "no") return "no";
	if (answer === "d" || answer === "diff") return "diff";
	return "invalid";
}

/**
 * What to do with a typed answer while an edit waits. The proposal id always comes
 * from the waiting proposal, never from the typed text, so an answer typed for one
 * edit cannot approve another.
 */
export function answerProposal(pending: { id: string }, text: string):
	| { action: "resolve"; proposalId: string; accept: boolean }
	| { action: "diff" }
	| { action: "invalid"; text: string } {
	const answer = parseProposalAnswer(text);
	if (answer === "yes" || answer === "no") return { action: "resolve", proposalId: pending.id, accept: answer === "yes" };
	if (answer === "diff") return { action: "diff" };
	return { action: "invalid", text: "Answer y (apply the edit), n (reject it) or d (show the diff)." };
}
