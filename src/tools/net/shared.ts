import type { NetResult } from "../../shared/net.ts";
import { classifyHostCommand, resolveHost, type HostToolContext } from "../hosts/index.ts";

export const MAX_REPLY_LINES = 40;
const SAFE_IDENT_RE = /^[a-zA-Z0-9_.:-]+$/;

export type NetToolContext = HostToolContext & {
	netResults?: Map<string, NetResult>;
	lastNetResult?: NetResult;
	netResultSeq?: number;
};

export function capLines(lines: string[], max = MAX_REPLY_LINES): string {
	if (lines.length <= max) return lines.join("\n");
	const head = lines.slice(0, max - 1);
	head.push(`... (${lines.length - (max - 1)} more lines omitted)`);
	return head.join("\n");
}

export function validateSafeIdent(value: string, label: string): string | undefined {
	if (!SAFE_IDENT_RE.test(value)) {
		return `Invalid ${label} "${value}". Use letters, digits, dots, colons, underscores or hyphens.`;
	}
	return undefined;
}

export function nextNetId(ctx: NetToolContext, prefix: string): string {
	ctx.netResultSeq = (ctx.netResultSeq ?? 0) + 1;
	return `${prefix}-${ctx.netResultSeq}`;
}

export function storeNetResult(ctx: NetToolContext, result: NetResult): void {
	ctx.netResults ??= new Map();
	ctx.netResults.set(result.id, result);
	ctx.lastNetResult = result;
}

export function lookupNetResult(ref: string, ctx: NetToolContext): NetResult | undefined {
	const trimmed = ref.trim();
	if (!trimmed || trimmed === "last") return ctx.lastNetResult;
	const byId = ctx.netResults?.get(trimmed);
	if (byId) return byId;
	if (trimmed.startsWith("{")) {
		try {
			const parsed = JSON.parse(trimmed) as NetResult;
			if (parsed && typeof parsed === "object" && "kind" in parsed) return parsed;
		} catch {
			return undefined;
		}
	}
	return undefined;
}

export function consumeHostApproval(ctx: HostToolContext): boolean {
	const hostCtx = ctx as HostToolContext & { hostCallApproved?: boolean };
	if (hostCtx.hostCallApproved) {
		hostCtx.hostCallApproved = false;
		return true;
	}
	return false;
}

export async function checkNetCommandSafety(
	hostName: string,
	cmd: string,
	ctx: HostToolContext,
	preApproved = false,
): Promise<{ ok: true } | { ok: false; text: string }> {
	const resolved = resolveHost(hostName, ctx);
	if (!resolved.ok) return { ok: false, text: resolved.error };
	const verdict = classifyHostCommand(cmd, resolved.host, { askRemote: ctx.askRemote });
	if (verdict.decision === "deny") {
		return { ok: false, text: verdict.reason ?? "Command is refused." };
	}
	if (verdict.decision === "ask" && !preApproved) {
		if (ctx.onQuestion) {
			const answer = await ctx.onQuestion(
				{ question: `Run on host "${hostName}": ${cmd}`, assumption: "no" },
				ctx.signal,
			);
			if (answer && /^(?:y|yes|ok|allow|approve|approved)$/i.test(answer.trim())) {
				return { ok: true };
			}
			return { ok: false, text: `Rejected: user did not approve "${cmd}" on "${hostName}".` };
		}
		return { ok: false, text: `Approval required before running "${cmd}" on "${hostName}".` };
	}
	return { ok: true };
}
