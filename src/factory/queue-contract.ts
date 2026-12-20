// REL3-A6 B: what a reproducer or acceptance bench must demonstrate for a synchronous bounded queue, and an independent
// evaluator of per-cycle observations taken by a harness-owned monitor. Interfaces agreed by the lead (A/B/C); B owns this file.

/** How the queue's ports play the handshake roles. A flag that means "cannot accept" (full) or "has nothing" (empty) is inverted. */
export interface QueueRoles {
	clock: string;
	reset?: { name: string; activeLow: boolean };
	inValid: string;
	inReady: { name: string; inverted: boolean };
	inData?: string;
	outValid: { name: string; inverted: boolean };
	outReady: string;
	outData?: string;
}

export type QueueRequirementId = "capacity";

/** The resolved contract. Every fact names where it came from; none is read from the implementation's logic. */
export interface QueueContract {
	kind: "sync-queue";
	/** The definition the contract is about, and the instance path when A selected one (stream_top.u_fifo). */
	module: string;
	instancePath?: string;
	/** Resolved parameter overrides of that instance. */
	params: Record<string, string>;
	capacity: number;
	capacitySource: "request" | "parameter" | "project-check";
	requirement: { id: QueueRequirementId; text: string };
	roles: QueueRoles;
	/** Ports are sampled immediately before each rising clock edge. */
	sampling: "before-rising-edge";
	/** A word transfers in when inValid and inReady, and out when outValid and outReady, at the same sample. */
	transfer: "valid-and-ready";
	/** Whether a write offered while full is accepted when a read transfers in the same cycle. Unresolved is never judged. */
	simultaneousAtFull: "blocked" | "accepted" | "unresolved";
	/** sha256 of each source the contract was resolved from (target file, request). */
	sources: Record<string, string>;
}

export type QueueContractResult =
	| { ok: true; contract: QueueContract }
	| { ok: false; kind: "not-a-queue" | "unresolved"; reason: string; question?: string; capacityQuestion?: boolean };

/** One sample from the harness monitor: the raw binary value of each role port, by port name. */
export interface QueueObservation {
	cycle: number;
	values: Record<string, string>;
	/** Settled state at simulation end. No clock edge, hence no transfers. */
	end?: boolean;
	/** Post-NBA boundary observation only, never a transfer. */
	settled?: boolean;
}

export type QueueVerdict =
	| { kind: "mismatch"; cycle: number; requirement: QueueRequirementId; signal: string; expected: string; observed: string; occupancy: number; text: string }
	| { kind: "pass"; coverage: Record<string, number | boolean>; missing: string[] }
	| { kind: "inconclusive"; reason: string }
	| { kind: "invalid"; reason: string };

// ---------------------------------------------------------------------------------------------------------------------
// Implementation. Nothing below reads the implementation's logic: roles come from port names, capacity from the request
// or a resolved parameter, and expected behavior from the evaluator's own reference queue.

import { createHash } from "node:crypto";

/** Optional additions (compatible with QueueVerdict): `concerns` separates a capacity/readiness discrepancy from other ones such as data order. */
export type QueueMismatch = Extract<QueueVerdict, { kind: "mismatch" }> & { concerns?: "capacity" | "other"; overlap?: QueueOverlap };

/** REL3-A6 D2: the first accepted simultaneous read and write at partial occupancy, in the mismatch's reset epoch and
 * before it. Raw sampled bits by the contract's port names. Evidence for the review, never a verdict or an instruction. */
export interface QueueOverlap { cycle: number; occupancy: number; clock: string; write: Record<string, string>; read: Record<string, string> }

interface PortInfo { name: string; direction: string; width?: number }

const ROLE_NAMES = {
	inValid: ["in_valid", "in_vld", "s_valid", "s_axis_tvalid", "s_tvalid", "wr_valid", "wr_en", "wren", "push", "write", "we", "enq", "enq_valid", "write_en"],
	inReady: ["in_ready", "s_ready", "s_axis_tready", "s_tready", "wr_ready", "enq_ready"],
	inFull: ["full", "wr_full", "fifo_full"],
	outValid: ["out_valid", "out_vld", "m_valid", "m_axis_tvalid", "m_tvalid", "rd_valid", "deq_valid"],
	outEmpty: ["empty", "rd_empty", "fifo_empty"],
	outReady: ["out_ready", "m_ready", "m_axis_tready", "m_tready", "rd_ready", "rd_en", "rden", "pop", "read", "re", "deq", "deq_ready", "read_en"],
	inData: ["in_data", "s_data", "s_axis_tdata", "wr_data", "din", "data_in", "enq_data", "push_data"],
	outData: ["out_data", "m_data", "m_axis_tdata", "rd_data", "dout", "data_out", "deq_data"],
};

const CLOCK_RE = /^(?:clk|clock|aclk|[a-z0-9]+_clk|clk_[a-z0-9]+)$/;
const RESET_RE = /^(?:(?:[a-z0-9]+_)?(?:rst|reset)(?:_?n)?|aresetn|rst_n)$/;
const DEPTH_PARAM_RE = /^(?:DEPTH|FIFO_DEPTH|QUEUE_DEPTH|CAPACITY|N_ENTRIES|NUM_ENTRIES|ENTRIES|[A-Z0-9_]*_DEPTH)$/;

const isJapanese = (text: string) => /[\u3040-\u30ff\u3400-\u9fff]/.test(text);
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

function notQueue(reason: string): QueueContractResult { return { ok: false, kind: "not-a-queue", reason }; }

function pick(ports: readonly PortInfo[], direction: string, names: string[]): PortInfo[] {
	return ports.filter((p) => p.direction === direction && names.includes(p.name.toLowerCase()));
}

function resolveRoles(ports: readonly PortInfo[]): { roles: QueueRoles } | { error: string } {
	const inputs = ports.filter((p) => p.direction === "input");
	const clocks = inputs.filter((p) => CLOCK_RE.test(p.name.toLowerCase()));
	if (clocks.length !== 1) return { error: clocks.length ? "several clocks" : "no clock" };
	const resets = inputs.filter((p) => RESET_RE.test(p.name.toLowerCase()));
	if (resets.length > 1) return { error: "several resets" };
	const one = (label: string, found: PortInfo[]): PortInfo | undefined | string => (found.length > 1 ? `ambiguous ${label}` : found[0]);
	const inValid = one("write valid", pick(ports, "input", ROLE_NAMES.inValid));
	const outReady = one("read ready", pick(ports, "input", ROLE_NAMES.outReady));
	const inData = one("write data", pick(ports, "input", ROLE_NAMES.inData));
	const outData = one("read data", pick(ports, "output", ROLE_NAMES.outData));
	const inReadyPos = pick(ports, "output", ROLE_NAMES.inReady);
	const inReadyNeg = pick(ports, "output", ROLE_NAMES.inFull);
	const outValidPos = pick(ports, "output", ROLE_NAMES.outValid);
	const outValidNeg = pick(ports, "output", ROLE_NAMES.outEmpty);
	for (const v of [inValid, outReady, inData, outData]) if (typeof v === "string") return { error: v };
	if (inReadyPos.length + inReadyNeg.length > 1) return { error: "ambiguous write readiness" };
	if (outValidPos.length + outValidNeg.length > 1) return { error: "ambiguous read validity" };
	if (!inValid) return { error: "no write-valid port" };
	if (!outReady) return { error: "no read-ready port" };
	const inReady = inReadyPos[0] ?? inReadyNeg[0];
	const outValid = outValidPos[0] ?? outValidNeg[0];
	if (!inReady) return { error: "no write-readiness or full port" };
	if (!outValid) return { error: "no read-valid or empty port" };
	const reset = resets[0] ? { name: resets[0].name, activeLow: /n$/i.test(resets[0].name) } : undefined;
	return {
		roles: {
			clock: clocks[0]!.name,
			...(reset ? { reset } : {}),
			inValid: (inValid as PortInfo).name,
			inReady: { name: inReady.name, inverted: inReadyNeg.length > 0 },
			...(inData ? { inData: (inData as PortInfo).name } : {}),
			outValid: { name: outValid.name, inverted: outValidNeg.length > 0 },
			outReady: (outReady as PortInfo).name,
			...(outData ? { outData: (outData as PortInfo).name } : {}),
		},
	};
}

/** The capacity the request states as intended: "instead of 16", "should hold 16", "16 ワードではなく 15 ワード". Observed numbers ("only 15") are excluded. */
function requestCapacity(request: string): { value?: number; ambiguous?: boolean } {
	const first = (re: RegExp) => { const m = re.exec(request); return m ? Number(m[1]) : undefined; };
	const direct =
		first(/(?:instead of|rather than)\s+(\d+)/i)
		?? first(/(\d+)\s*(?:ワード|個|エントリ|語|件)?\s*(?:ではなく|でなく|のはずが|のはず)/)
		?? first(/(?:should|must|is meant to|is supposed to|needs? to)\s+(?:hold|accept|store|take)\s+(?:up to\s+)?(\d+)/i)
		?? first(/(?:capacity|depth)\s+(?:of\s+)?(\d+)/i);
	if (direct !== undefined) return { value: direct };
	const found = new Set<number>();
	const unit = /(\d+)\s*(?:words?|entries|entry|items?|elements?|slots?|ワード|個|エントリ|語)/gi;
	for (const m of request.matchAll(unit)) {
		const before = request.slice(Math.max(0, m.index - 6), m.index).toLowerCase();
		const after = request.slice(m.index + m[0].length, m.index + m[0].length + 4);
		if (/only\s*$|just\s*$/.test(before) || after.startsWith("しか")) continue;
		// Relative offsets ("1 entry early", "1 エントリ早く") are not capacities.
		if (/^\s*(?:too\s+)?(?:early|late|sooner|later|before|after)\b/i.test(request.slice(m.index + m[0].length)) || /^\s*(?:早く|遅く|早め|遅れ|前|後)/.test(after)) continue;
		found.add(Number(m[1]));
	}
	if (found.size > 1) return { ambiguous: true };
	return found.size === 1 ? { value: [...found][0]! } : {};
}

function paramCapacity(params: Record<string, string>): number | undefined {
	for (const [name, value] of Object.entries(params)) if (DEPTH_PARAM_RE.test(name) && /^\d+$/.test(value.trim())) return Number(value.trim());
	return undefined;
}

const capacityRequest = (request: string) =>
	/(?:hold|accept|store|full|refus|reject|capacity|entries|how many|premature|too early)/i.test(request) || /(?:保持|格納|満杯|いっぱい|容量|ワード|受け付け|拒否)/.test(request);

function simultaneousPolicy(request: string): QueueContract["simultaneousAtFull"] {
	const about = (/(?:same cycle|simultaneous|at the same time|while reading)/i.test(request) || /同時/.test(request)) && (/full/i.test(request) || /満杯/.test(request));
	if (!about) return "unresolved";
	const blocked = /(?:block|refus|reject|not accept|must wait)/i.test(request) || /(?:拒否|受け付けない|ブロック)/.test(request);
	const accepted = /(?:accepts?|allow|permit)/i.test(request) || /(?:受け付ける|許可)/.test(request);
	return blocked === accepted ? "unresolved" : blocked ? "blocked" : "accepted";
}

export function resolveQueueContract(input: {
	request: string;
	module: string;
	ports: readonly PortInfo[];
	params: Record<string, string>;
	instancePath?: string;
	sources?: Record<string, string>;
}): QueueContractResult {
	const resolved = resolveRoles(input.ports);
	if ("error" in resolved) return notQueue(`${input.module} is not a synchronous bounded queue: ${resolved.error}`);
	const ja = isJapanese(input.request);
	const ask = (reason: string, en: string, jp: string): QueueContractResult => ({ ok: false, kind: "unresolved", reason, question: ja ? jp : en, capacityQuestion: capacityRequest(input.request) });
	if (!capacityRequest(input.request)) return ask("the request is not about capacity, the only supported requirement", "Which queue behavior should the test demonstrate? Only capacity (how many words it holds) is supported.", "テストで確認する動作はどれですか。現在は容量（保持できるワード数）のみ対応しています。");
	const stated = requestCapacity(input.request);
	const param = paramCapacity(input.params);
	if (stated.ambiguous) return ask("the request mentions several different counts", "Which number of words should the queue hold?", "キューが保持すべきワード数はいくつですか。");
	if (stated.value !== undefined && param !== undefined && stated.value !== param) {
		return ask(`the request says ${stated.value} but the instance parameter resolves to ${param}`, `The request says the queue should hold ${stated.value} words, but the instance is configured for ${param}. Which is intended?`, `依頼ではキューが ${stated.value} ワードを保持するはずですが、インスタンスの設定は ${param} です。どちらが正しいですか。`);
	}
	const capacity = stated.value ?? param;
	if (capacity === undefined || capacity < 2) return ask("no capacity is stated in the request or resolved from a depth parameter", "How many words should the queue hold?", "キューは何ワードを保持するはずですか。");
	const sources: Record<string, string> = { request: sha256(input.request) };
	for (const [file, text] of Object.entries(input.sources ?? {})) sources[file] = sha256(text);
	return {
		ok: true,
		contract: {
			kind: "sync-queue",
			module: input.module,
			...(input.instancePath ? { instancePath: input.instancePath } : {}),
			params: { ...input.params },
			capacity,
			capacitySource: stated.value !== undefined ? "request" : "parameter",
			requirement: { id: "capacity", text: input.request },
			roles: resolved.roles,
			sampling: "before-rising-edge",
			transfer: "valid-and-ready",
			simultaneousAtFull: simultaneousPolicy(input.request),
			sources,
		},
	};
}

/** Ports the monitor samples, clock excluded, in a fixed order. */
export function queueMonitorPorts(contract: QueueContract): string[] {
	const r = contract.roles;
	return [r.reset?.name, r.inValid, r.inReady.name, r.inData, r.outValid.name, r.outReady, r.outData].filter((n): n is string => !!n);
}

/** Plain JavaScript (no imports, no types) so the generated verification script can embed it verbatim. */
export const QUEUE_EVALUATOR_SOURCE = `
function evaluateQueue(contract, observations) {
	var r = contract.roles, cap = contract.capacity, policy = contract.simultaneousAtFull;
	function unknown(s) { return typeof s !== "string" || !/^[01]+$/.test(s); }
	function unknownOutput(ob, name) {
		return { kind: "inconclusive", reason: "cycle " + ob.cycle + ": missing or unknown " + name + " cannot establish queue behavior" };
	}
	function bit(s) { return /1/.test(s) ? 1 : 0; }
	var occ = 0, q = [], judged = 0, totalIn = 0, maxOcc = 0, wasFull = false, initialized = !r.reset;
	var cov = { maxOccupancy: 0, reachedCapacityMinus1WithWrite: false, reachedFull: false, blockedWritesAtFull: 0, drainedFromFull: false, simultaneousPartial: false, wraps: 0, ordered: false };
	var hasData = !!(r.inData && r.outData);
	// The first accepted read and write at partial occupancy in this reset epoch, before any mismatch. Evidence only.
	var overlap = null;
	function mismatch(ob, signal, expected, observed, concerns, label) {
		var text = "cycle " + ob.cycle + ": " + signal + " expected " + expected + " observed " + observed + " with " + occ + " stored (capacity " + cap + ")";
		var m = { kind: "mismatch", cycle: ob.cycle, requirement: "capacity", concerns: concerns, signal: signal, expected: expected, observed: observed, occupancy: occ, text: text };
		if (overlap) m.overlap = overlap;
		return m;
	}
	for (var i = 0; i < observations.length; i++) {
		var ob = observations[i], v = ob.values || {};
		if (ob.settled) {
			// A falling-edge bench may start draining immediately after checking full.
			// Use only the settled no-read flag for positive boundary coverage.
			if (initialized && occ === cap && v[r.outReady] === "0" && v[r.inReady.name] === (r.inReady.inverted ? "1" : "0")) {
				cov.reachedFull = true; wasFull = true;
			}
			continue;
		}
		if (ob.end && i !== observations.length - 1) return { kind: "invalid", reason: "samples follow the final snapshot" };
		if (r.reset) {
			var rv = v[r.reset.name];
			if (unknown(rv)) return { kind: "invalid", reason: "cycle " + ob.cycle + ": the bench drives unknown values on reset (" + r.reset.name + ")" };
			var active = bit(rv) === (r.reset.activeLow ? 0 : 1);
			if (active) {
				if (!ob.end) initialized = true;
				occ = 0; q = []; totalIn = 0; wasFull = false; overlap = null;
				continue;
			}
			if (!initialized) continue;
		}
		if (unknown(v[r.inValid]) || unknown(v[r.outReady])) return { kind: "invalid", reason: "cycle " + ob.cycle + ": the bench drives unknown values on " + (unknown(v[r.inValid]) ? r.inValid : r.outReady) + " outside reset" };
		var inValid = bit(v[r.inValid]) === 1, outReady = bit(v[r.outReady]) === 1;
		if (!ob.end && inValid && hasData && unknown(v[r.inData])) return { kind: "invalid", reason: "cycle " + ob.cycle + ": the bench drives unknown values on " + r.inData + " while offering a write" };
		judged++;
		var atFull = occ === cap, outOffered = occ > 0 && outReady;
		// Readiness: expected from occupancy alone. At full with a read offered the policy decides; unresolved is not judged.
		var judgeReady = !(atFull && outOffered && policy === "unresolved");
		var expReady = atFull ? (outOffered && policy === "accepted") : true;
		var raw = v[r.inReady.name];
		if (unknown(raw)) return unknownOutput(ob, r.inReady.name);
		var obsReady = r.inReady.inverted ? 1 - bit(raw) : bit(raw);
		if (judgeReady) {
			if (obsReady !== (expReady ? 1 : 0)) {
				var expRaw = r.inReady.inverted ? (expReady ? 0 : 1) : (expReady ? 1 : 0);
				return mismatch(ob, r.inReady.name, String(expRaw), raw, "capacity");
			}
		}
		var expValid = occ > 0;
		var vraw = v[r.outValid.name];
		if (unknown(vraw)) return unknownOutput(ob, r.outValid.name);
		var obsValid = r.outValid.inverted ? 1 - bit(vraw) : bit(vraw);
		if (obsValid !== (expValid ? 1 : 0)) {
			return mismatch(ob, r.outValid.name, String(r.outValid.inverted ? (expValid ? 0 : 1) : (expValid ? 1 : 0)), vraw, "other");
		}
		if (hasData && occ > 0) {
			var d = v[r.outData];
			if (unknown(d)) return unknownOutput(ob, r.outData);
			if (d !== q[0]) return mismatch(ob, r.outData, q[0], d, "other");
			cov.ordered = true;
		}
		// A read at full may allow the next write. Require separate evidence that the queue
		// actually refuses a write with no read. A terminal snapshot can show the flag only.
		if (atFull && !outOffered) { cov.reachedFull = true; wasFull = true; }
		if (ob.end) break;
		if (occ === cap - 1 && inValid) cov.reachedCapacityMinus1WithWrite = true;
		if (atFull && inValid && judgeReady && !expReady) cov.blockedWritesAtFull++;
		if (inValid && outReady && occ > 0 && occ < cap) {
			cov.simultaneousPartial = true;
			if (!overlap) {
				var write = {}, read = {};
				write[r.inValid] = v[r.inValid]; write[r.inReady.name] = raw;
				read[r.outReady] = v[r.outReady]; read[r.outValid.name] = vraw;
				overlap = { cycle: ob.cycle, occupancy: occ, clock: r.clock, write: write, read: read };
			}
		}
		// An unresolved policy is not judged: at that one sample the reference follows the design's own defined choice and
		// keeps judging everything after it. An unknown readiness there gives no choice to follow.
		var dontCare = atFull && inValid && outOffered && policy === "unresolved";
		if (dontCare) cov.simultaneousAtFullUnjudged = (cov.simultaneousAtFullUnjudged || 0) + 1;
		var expIn = inValid && (occ < cap || (outOffered && policy === "accepted") || (dontCare && obsReady === 1));
		var expOut = outOffered;
		if (expOut) { occ--; if (hasData) q.shift(); }
		if (expIn) {
			occ++; totalIn++;
			cov.wraps = Math.max(cov.wraps, Math.floor(totalIn / cap));
			if (hasData) q.push(v[r.inData]);
		}
		if (occ > maxOcc) maxOcc = occ;
		if (wasFull && occ === 0) cov.drainedFromFull = true;
	}
	if (!initialized) return { kind: "invalid", reason: "the monitor never observed an active reset on " + r.reset.name + " at a clock edge" };
	if (judged === 0) return { kind: "invalid", reason: "the monitor produced no samples after reset" };
	cov.maxOccupancy = maxOcc;
	if (!cov.reachedCapacityMinus1WithWrite) {
		return { kind: "inconclusive", reason: "the queue never held " + (cap - 1) + " words with a write offered (maximum " + maxOcc + "); the stimulus drains it or stops early" };
	}
	if (!cov.reachedFull) return { kind: "inconclusive", reason: "no full sample without a concurrent read (reachedFull)" };
	var missing = [];
	for (var k in cov) { if (cov[k] === false || cov[k] === 0) missing.push(k); }
	return { kind: "pass", coverage: cov, missing: missing };
}
`;

export function evaluateQueue(contract: QueueContract, observations: readonly QueueObservation[]): QueueVerdict {
	return (new Function(`${QUEUE_EVALUATOR_SOURCE}\nreturn evaluateQueue;`)() as (c: QueueContract, o: readonly QueueObservation[]) => QueueVerdict)(contract, observations);
}
