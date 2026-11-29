import path from "node:path";
import type { HostConfig } from "../../config.ts";

export type SafetyDecision = "allow" | "ask" | "deny";

export interface SafetyVerdict {
	decision: SafetyDecision;
	reason?: string;
}

const ALWAYS_ALLOWED_BIN = new Set([
	"iperf3",
	"ping",
	"sockperf",
	"tcpdump",
	"tshark",
	"cat",
	"ls",
	"ps",
	"uptime",
	"nproc",
	"free",
]);

const ALWAYS_REFUSED_BIN = new Set(["reboot", "shutdown", "poweroff", "halt"]);
const PCI_DANGER_PATH = /^\/sys\/bus\/pci\/.*\/(?:reset|remove)$/;
const NET_STATS_PATH = /^\/sys\/class\/net\/[^/]+\/statistics(?:\/|$)/;
const STAT_READERS = new Set(["cat", "head", "tail", "grep", "wc"]);
const IP_MODIFY_ACTIONS = new Set(["add", "del", "delete", "set", "change", "replace", "flush"]);

interface ParsedSegment {
	tokens: string[];
	redirects: string[];
	substitutions: string[];
	unclosed: boolean;
}

/** Splits a shell command into pipeline/list segments while extracting $(...) and `...`. */
function parseSegments(input: string): ParsedSegment[] {
	const segments: ParsedSegment[] = [];
	let tokens: string[] = [];
	let redirects: string[] = [];
	let substitutions: string[] = [];
	let current = "";
	let hasToken = false;
	let quote: "'" | '"' | null = null;
	let expectRedirectTarget = false;
	let unclosed = false;

	const pushToken = () => {
		if (!hasToken) return;
		if (expectRedirectTarget) {
			redirects.push(current);
			expectRedirectTarget = false;
		} else {
			tokens.push(current);
		}
		current = "";
		hasToken = false;
	};

	const pushSegment = () => {
		pushToken();
		if (tokens.length > 0 || redirects.length > 0 || substitutions.length > 0) {
			segments.push({ tokens, redirects, substitutions, unclosed });
		}
		tokens = [];
		redirects = [];
		substitutions = [];
	};

	for (let i = 0; i < input.length; i++) {
		const ch = input[i]!;
		if (quote === "'") {
			if (ch === "'") quote = null;
			else current += ch;
			continue;
		}
		if (quote === '"') {
			if (ch === "\\" && i + 1 < input.length) {
				current += input[++i]!;
			} else if (ch === '"') {
				quote = null;
			} else if (ch === "$" && input[i + 1] === "(") {
				const inner = readParenSub(input, i + 2);
				if (inner.unclosed) unclosed = true;
				substitutions.push(inner.body);
				current += "$(sub)";
				i = inner.end;
			} else if (ch === "`") {
				const inner = readBacktickSub(input, i + 1);
				if (inner.unclosed) unclosed = true;
				substitutions.push(inner.body);
				current += "`sub`";
				i = inner.end;
			} else {
				current += ch;
			}
			continue;
		}

		// Unquoted
		if (ch === "\\" && i + 1 < input.length) {
			current += input[++i]!;
			hasToken = true;
		} else if (ch === "'" || ch === '"') {
			quote = ch;
			hasToken = true;
		} else if (ch === "$" && input[i + 1] === "(") {
			const inner = readParenSub(input, i + 2);
			if (inner.unclosed) unclosed = true;
			substitutions.push(inner.body);
			current += "$(sub)";
			hasToken = true;
			i = inner.end;
		} else if (ch === "`") {
			const inner = readBacktickSub(input, i + 1);
			if (inner.unclosed) unclosed = true;
			substitutions.push(inner.body);
			current += "`sub`";
			hasToken = true;
			i = inner.end;
		} else if (ch === "|" || ch === "&" || ch === ";" || ch === "\n") {
			if ((ch === "|" || ch === "&") && input[i + 1] === ch) i++;
			pushSegment();
		} else if (ch === ">") {
			// Handle 1>, 2>, &>, >>
			if (hasToken && /^[0-9&]+$/.test(current)) {
				current = "";
				hasToken = false;
			} else {
				pushToken();
			}
			if (input[i + 1] === ">") i++;
			expectRedirectTarget = true;
		} else if (/\s/.test(ch)) {
			pushToken();
		} else {
			current += ch;
			hasToken = true;
		}
	}
	if (quote !== null) unclosed = true;
	pushSegment();
	if (unclosed && segments.length === 0) {
		segments.push({ tokens: [], redirects: [], substitutions: [], unclosed: true });
	}
	return segments;
}

function readParenSub(input: string, start: number): { body: string; end: number; unclosed: boolean } {
	let depth = 1;
	let quote: "'" | '"' | null = null;
	let body = "";
	for (let i = start; i < input.length; i++) {
		const ch = input[i]!;
		if (quote === "'") {
			if (ch === "'") quote = null;
			body += ch;
		} else if (quote === '"') {
			if (ch === "\\" && i + 1 < input.length) {
				body += ch + input[++i]!;
				continue;
			}
			if (ch === '"') quote = null;
			body += ch;
		} else {
			if (ch === "\\" && i + 1 < input.length) {
				body += ch + input[++i]!;
				continue;
			}
			if (ch === "'" || ch === '"') quote = ch;
			else if (ch === "(") depth++;
			else if (ch === ")") {
				depth--;
				if (depth === 0) return { body, end: i, unclosed: false };
			}
			body += ch;
		}
	}
	return { body, end: input.length - 1, unclosed: true };
}

function readBacktickSub(input: string, start: number): { body: string; end: number; unclosed: boolean } {
	let body = "";
	for (let i = start; i < input.length; i++) {
		const ch = input[i]!;
		if (ch === "\\" && i + 1 < input.length) {
			body += input[++i]!;
			continue;
		}
		if (ch === "`") return { body, end: i, unclosed: false };
		body += ch;
	}
	return { body, end: input.length - 1, unclosed: true };
}

function baseCmd(token: string): string {
	return path.posix.basename(token.replace(/\\/g, "/"));
}

function stripEnvAssignments(tokens: string[]): string[] {
	let i = 0;
	while (i < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i]!)) i++;
	return tokens.slice(i);
}

function isWriteToPciDanger(tokens: string[], redirects: string[]): boolean {
	for (const target of redirects) {
		if (PCI_DANGER_PATH.test(target)) return true;
	}
	if (tokens.length === 0) return false;
	const bin = baseCmd(tokens[0]!);
	if (bin === "tee" || bin === "cp" || bin === "mv" || bin === "truncate") {
		return tokens.slice(1).some((arg) => PCI_DANGER_PATH.test(arg));
	}
	if (bin === "dd") {
		return tokens.slice(1).some((arg) => arg.startsWith("of=") && PCI_DANGER_PATH.test(arg.slice(3)));
	}
	return false;
}

function matchesAllowList(tokens: string[], allow: readonly string[] | undefined): boolean {
	if (!allow?.length || tokens.length === 0) return false;
	const bin = baseCmd(tokens[0]!);
	for (const entry of allow) {
		const parts = entry.trim().split(/\s+/).filter(Boolean);
		if (parts.length === 0 || tokens.length < parts.length) continue;
		const headMatch = baseCmd(parts[0]!) === bin || parts[0] === tokens[0];
		if (!headMatch) continue;
		if (parts.slice(1).every((part, idx) => tokens[idx + 1] === part)) return true;
	}
	return false;
}

function isAllowedIpCommand(args: string[]): boolean {
	// ip -s link [show ...], ip addr [show ...], ip route [show|get ...]
	let i = 0;
	let hasStats = false;
	while (i < args.length && args[i]!.startsWith("-")) {
		if (args[i] === "-s" || args[i] === "-stats" || args[i] === "-statistics") hasStats = true;
		i++;
	}
	const obj = args[i];
	if (!obj) return false;
	const action = args[i + 1];
	if (action && IP_MODIFY_ACTIONS.has(action)) return false;
	if (obj === "link" || obj === "l") return hasStats;
	if (obj === "addr" || obj === "a" || obj === "address") return true;
	if (obj === "route" || obj === "r") return true;
	return false;
}

function isAllowedEthtool(args: string[]): boolean {
	return args.includes("-S") || args.includes("-i") || args.includes("--statistics") || args.includes("--driver");
}

function isBenignRedirect(target: string): boolean {
	return target === "/dev/null" || target.startsWith("&");
}

function combineVerdicts(verdicts: SafetyVerdict[]): SafetyVerdict {
	const denied = verdicts.find((v) => v.decision === "deny");
	if (denied) return denied;
	const asked = verdicts.find((v) => v.decision === "ask");
	if (asked) return asked;
	return { decision: "allow" };
}

function unwrapSudo(tokens: string[]): { isSudo: boolean; rest: string[] } {
	if (tokens.length === 0 || baseCmd(tokens[0]!) !== "sudo") return { isSudo: false, rest: tokens };
	let i = 1;
	while (i < tokens.length) {
		const arg = tokens[i]!;
		if (arg === "-u" || arg === "-g" || arg === "-h" || arg === "-p" || arg === "-C") {
			i += 2;
			continue;
		}
		if (arg.startsWith("-")) {
			i++;
			continue;
		}
		break;
	}
	return { isSudo: true, rest: tokens.slice(i) };
}

function unwrapShellDashC(tokens: string[]): string | undefined {
	if (tokens.length < 2) return undefined;
	const bin = baseCmd(tokens[0]!);
	if (bin !== "bash" && bin !== "sh") return undefined;
	for (let i = 1; i < tokens.length - 1; i++) {
		const arg = tokens[i]!;
		if (arg === "-c" || /^-[a-zA-Z]*c$/.test(arg)) {
			return tokens[i + 1];
		}
	}
	return undefined;
}

function classifySegment(seg: ParsedSegment, host?: HostConfig): SafetyVerdict {
	const subVerdicts = seg.substitutions.map((sub) => classifyRaw(sub, host));
	const tokens = stripEnvAssignments(seg.tokens);

	if (isWriteToPciDanger(tokens, seg.redirects)) {
		return { decision: "deny", reason: "Refused: writing to /sys/bus/pci/**/reset or remove is always blocked." };
	}

	const { isSudo, rest } = unwrapSudo(tokens);

	// Check inner command for always-refused forms even under sudo or ip netns exec
	const effective = rest.length >= 4 && baseCmd(rest[0]!) === "ip" && rest[1] === "netns" && rest[2] === "exec"
		? rest.slice(4)
		: rest;

	if (effective.length > 0) {
		const bin = baseCmd(effective[0]!);
		if (ALWAYS_REFUSED_BIN.has(bin)) {
			return { decision: "deny", reason: `Refused: "${bin}" is always blocked.` };
		}
		if ((bin === "init" || bin === "telinit") && (effective[1] === "0" || effective[1] === "6")) {
			return { decision: "deny", reason: `Refused: "${bin} ${effective[1]}" is always blocked.` };
		}
		if (bin === "systemctl" && effective.slice(1).some((a) => a === "reboot" || a === "poweroff" || a === "halt")) {
			return { decision: "deny", reason: "Refused: systemctl reboot/poweroff/halt is always blocked." };
		}
	}

	const shellScript = unwrapShellDashC(effective);
	if (shellScript !== undefined) {
		const inner = classifyRaw(shellScript, host);
		if (inner.decision === "deny") return inner;
		if (subVerdicts.some((v) => v.decision === "deny")) return combineVerdicts(subVerdicts);
		if (isSudo && !matchesAllowList(tokens, host?.allow)) {
			return { decision: "ask", reason: "sudo requires approval." };
		}
		return combineVerdicts([...subVerdicts, inner]);
	}

	const subCombined = combineVerdicts(subVerdicts);
	if (subCombined.decision === "deny") return subCombined;

	if (seg.unclosed) {
		return { decision: "ask", reason: "Unclosed quote or substitution requires approval." };
	}

	if (tokens.length === 0) {
		return subVerdicts.length > 0 ? subCombined : { decision: "ask", reason: "Empty command requires approval." };
	}

	// Host allow list (cannot override deny above)
	if (matchesAllowList(tokens, host?.allow) || (!isSudo && matchesAllowList(effective, host?.allow))) {
		if (seg.redirects.some((r) => !isBenignRedirect(r))) {
			return { decision: "ask", reason: "Output redirection requires approval." };
		}
		return subCombined;
	}

	if (isSudo) {
		return { decision: "ask", reason: "sudo requires approval." };
	}

	if (seg.redirects.some((r) => !isBenignRedirect(r))) {
		return { decision: "ask", reason: "Output redirection requires approval." };
	}

	if (effective.length === 0) {
		return { decision: "ask", reason: "Command requires approval." };
	}

	const bin = baseCmd(effective[0]!);
	const args = effective.slice(1);
	const isAllowed =
		ALWAYS_ALLOWED_BIN.has(bin) ||
		(bin === "ethtool" && isAllowedEthtool(args)) ||
		(bin === "ip" && isAllowedIpCommand(args)) ||
		(STAT_READERS.has(bin) && args.some((a) => NET_STATS_PATH.test(a)));

	if (!isAllowed) {
		return { decision: "ask", reason: `Command "${bin}" is not in the measurement allow-list.` };
	}

	return subCombined;
}

function classifyRaw(command: string, host?: HostConfig): SafetyVerdict {
	const segments = parseSegments(command);
	if (segments.length === 0) {
		return { decision: "ask", reason: "Empty command requires approval." };
	}
	return combineVerdicts(segments.map((seg) => classifySegment(seg, host)));
}

/** Classifies a command for host_run / host_start into allow, ask, or deny. */
export function classifyHostCommand(
	command: string,
	host?: HostConfig,
	options?: { askRemote?: boolean },
): SafetyVerdict {
	const verdict = classifyRaw(command, host);
	if (verdict.decision === "deny") return verdict;
	if (options?.askRemote && verdict.decision === "allow") {
		return { decision: "ask", reason: "Ask before every remote command is enabled." };
	}
	return verdict;
}
