// Constraint checker, Vivado report parsers and implementation gates for autonomous design (A5).
// Plain ESM with no imports from the harness: the same file runs inside a run workspace (copied as checks/impl_gates.mjs, driven
// by checks/impl_gate.mjs) and in the harness unit tests, so one rule set decides both. It holds no task logic: every target value
// comes from the frozen build spec (checks/build.json), which the harness derives from approved facts and the plan.
//
// Rules that never bend: a missing report fails, a stale output fails, the part and clock periods come from the facts and nothing
// here relaxes a period, demotes a severity or ignores a violation. Exceptions need a plan declaration with a reason.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// ---------------------------------------------------------------- constraint checker

/** Split XDC text into statements: comments removed, `\` continuations joined, `;` separators honoured, braces and brackets kept whole. */
export function parseXdc(text) {
	const out = [];
	const lines = text.replace(/\\\r?\n/g, " ").split(/\r?\n/);
	lines.forEach((raw, idx) => {
		let depth = 0, cur = "", inStr = false;
		const flush = () => { const t = cur.trim(); if (t) out.push({ line: idx + 1, text: t, words: words(t) }); cur = ""; };
		for (let i = 0; i < raw.length; i++) {
			const c = raw[i];
			if (c === '"') inStr = !inStr;
			if (!inStr) {
				if (c === "{" || c === "[") depth++;
				else if (c === "}" || c === "]") depth = Math.max(0, depth - 1);
				else if (c === "#" && depth === 0 && (cur.trim() === "" || /\s$/.test(cur))) break;
				else if (c === ";" && depth === 0) { flush(); continue; }
			}
			cur += c;
		}
		flush();
	});
	return out;
}
function words(s) {
	const w = [];
	let i = 0;
	while (i < s.length) {
		if (/\s/.test(s[i])) { i++; continue; }
		let j = i, depth = 0, inStr = false;
		for (; j < s.length; j++) {
			const c = s[j];
			if (c === '"') inStr = !inStr;
			if (inStr) continue;
			if (c === "{" || c === "[") depth++;
			else if (c === "}" || c === "]") depth--;
			else if (/\s/.test(c) && depth <= 0) break;
		}
		w.push(s.slice(i, j));
		i = j;
	}
	return w;
}
const unwrap = (t) => (t.startsWith("{") && t.endsWith("}")) || (t.startsWith('"') && t.endsWith('"')) ? t.slice(1, -1) : t;

/** Names inside `[get_ports ...]`. Returns { names, ok }; ok is false for any other object query (not understood, so not trusted). */
function portTargets(token) {
	const m = /^\[\s*get_ports\s+(.*)\]$/s.exec(token);
	if (!m) return { names: [], ok: false };
	const names = [];
	for (const w of words(m[1])) {
		if (w.startsWith("-")) return { names: [], ok: false };
		const inner = unwrap(w);
		for (const n of inner.startsWith("{") ? [inner] : words(inner)) names.push(unwrap(n));
	}
	return { names, ok: true };
}

const BIT = (p, i) => p.width === 1 ? p.name : `${p.name}[${i}]`;
const wildcard = (pattern) => new RegExp("^" + pattern.replace(/[.+^${}()|\\[\]]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".") + "$");

const EXCEPTIONS = new Set(["set_false_path", "set_max_delay", "set_min_delay", "set_multicycle_path", "set_clock_groups", "set_disable_timing", "set_case_analysis", "set_clock_sense", "set_bus_skew", "set_data_check"]);
const IO_DELAYS = new Set(["set_input_delay", "set_output_delay", "set_input_jitter", "set_system_jitter"]);
const CLOCK_TUNING = new Set(["set_clock_latency", "set_clock_uncertainty", "set_propagated_clock", "create_generated_clock", "set_clock_transition"]);
const SUPPRESS = new Set(["set_msg_config", "set_param", "set_property_severity"]);
const BENIGN_PROPS = new Set(["DRIVE", "SLEW", "PULLTYPE", "DIFF_TERM", "DIFF_TERM_ADV", "OUTPUT_IMPEDANCE", "IBUF_LOW_PWR", "CFGBVS", "CONFIG_VOLTAGE", "CONFIG_MODE", "BITSTREAM.GENERAL.COMPRESS", "BITSTREAM.CONFIG.SPI_BUSWIDTH", "BITSTREAM.CONFIG.CONFIGRATE", "BITSTREAM.CONFIG.UNUSEDPIN"]);

/**
 * Judge an XDC against the build spec (facts and plan ports only). Problems are precise: each names the port, the line and the fact.
 * `spec`: { ports:[{name,width,pins,ioStandard}], clocks:[{name,ports,periodNs}], allowedPins, declaredExceptions:[{command,reason}] }.
 */
export function checkConstraints(xdc, spec) {
	const problems = [], notes = [];
	const stmts = parseXdc(xdc);
	const bits = new Map();
	for (const p of spec.ports) for (let i = 0; i < p.width; i++) bits.set(BIT(p, i), { port: p, bit: i, pin: undefined, std: undefined });
	const declared = new Map((spec.declaredExceptions ?? []).filter(e => e.command && e.reason?.trim()).map(e => [e.command, e.reason]));
	const resolve = (names, st) => {
		const hit = [];
		for (const n of names) {
			if (n.includes("*") || n.includes("?")) { const re = wildcard(n); const found = [...bits.keys()].filter(k => re.test(k)); if (!found.length) problems.push(`line ${st.line}: pattern ${n} matches no top-level port.`); hit.push(...found); }
			else if (bits.has(n)) hit.push(n);
			else problems.push(`line ${st.line}: constraint names port ${n}, which the top module ${spec.top ?? ""} does not have.`.replace("  ", " "));
		}
		return hit;
	};
	const clockDefs = [];
	const flagged = (st, kind) => {
		const cmd = st.words[0];
		if (declared.has(cmd)) notes.push(`line ${st.line}: ${cmd} is declared in the plan (${declared.get(cmd)}).`);
		else problems.push(`line ${st.line}: ${kind} \`${cmd}\` is not allowed: the harness never invents or relaxes timing, and the plan declares no ${cmd} with a reason. (${st.text.slice(0, 80)})`);
	};
	for (const st of stmts) {
		const [cmd, ...rest] = st.words;
		if (cmd === "set_property") {
			let props = [], i = 0, targetTokens = [];
			if (rest[0] === "-dict") { const kv = words(unwrap(rest[1] ?? "")); for (let k = 0; k + 1 < kv.length; k += 2) props.push([kv[k], unwrap(kv[k + 1])]); i = 2; targetTokens = rest.slice(i); }
			else { props = [[rest[0], unwrap(rest[1] ?? "")]]; targetTokens = rest.slice(2); }
			const target = targetTokens.join(" ");
			for (const [name, value] of props) {
				if (name === "PACKAGE_PIN" || name === "IOSTANDARD") {
					const { names, ok } = portTargets(target.trim());
					if (!ok) { problems.push(`line ${st.line}: ${name} must target [get_ports ...]; found ${target.slice(0, 60)}.`); continue; }
					for (const b of resolve(names, st)) { const e = bits.get(b); if (name === "PACKAGE_PIN") { if (e.pin && e.pin !== value) problems.push(`line ${st.line}: ${b} is assigned PACKAGE_PIN twice (${e.pin} and ${value}).`); e.pin = value; e.pinLine = st.line; } else { e.std = value; e.stdLine = st.line; } }
				} else if (BENIGN_PROPS.has(name)) continue;
				else if (/^(SEVERITY|CLOCK_DEDICATED_ROUTE|ALLOW_COMBINATORIAL_LOOPS|IS_ENABLED|DONT_TOUCH|LOC|BEL)$/.test(name) || name.startsWith("BITSTREAM.")) flagged(st, `property ${name}`);
				else flagged(st, `property ${name}`);
			}
		} else if (cmd === "create_clock") {
			let period, name, targets = [];
			for (let k = 0; k < rest.length; k++) {
				if (rest[k] === "-period") period = Number(rest[++k]);
				else if (rest[k] === "-name") name = unwrap(rest[++k]);
				else if (rest[k] === "-waveform") k++;
				else if (rest[k] === "-add") continue;
				else targets.push(rest[k]);
			}
			const names = targets.flatMap(t => { const r = portTargets(t); if (!r.ok) problems.push(`line ${st.line}: create_clock must target [get_ports ...].`); return r.names; });
			resolve(names, st);
			clockDefs.push({ line: st.line, period, name, ports: names });
		} else if (EXCEPTIONS.has(cmd)) flagged(st, "timing exception");
		else if (IO_DELAYS.has(cmd)) flagged(st, "I/O timing");
		else if (CLOCK_TUNING.has(cmd)) flagged(st, "clock adjustment");
		else if (SUPPRESS.has(cmd)) flagged(st, "message or parameter change");
		else flagged(st, "command");
	}
	// Every top port bit: pin and standard present and equal to the facts.
	for (const [b, e] of bits) {
		const want = e.port.pins[e.bit];
		if (!e.pin) problems.push(`port ${b} has no PACKAGE_PIN (facts say ${want}).`);
		else if (e.pin !== want) problems.push(`port ${b} is placed on ${e.pin} (line ${e.pinLine}) but the approved facts say ${want}.`);
		if (!e.std) problems.push(`port ${b} has no IOSTANDARD (facts say ${e.port.ioStandard}).`);
		else if (e.std !== e.port.ioStandard) problems.push(`port ${b} uses IOSTANDARD ${e.std} (line ${e.stdLine}) but the approved facts say ${e.port.ioStandard}.`);
	}
	const owners = new Map();
	for (const [b, e] of bits) if (e.pin) owners.set(e.pin, [...(owners.get(e.pin) ?? []), b]);
	for (const [pin, ports] of owners) {
		if (ports.length > 1) problems.push(`pin ${pin} is used by ${ports.join(" and ")}; a package pin serves one signal.`);
		if (spec.allowedPins && !spec.allowedPins.includes(pin)) problems.push(`pin ${pin} (${ports.join(", ")}) is not an approved board fact.`);
	}
	// Primary clocks: the facts' period, exactly, on the clock port.
	for (const c of spec.clocks) {
		const def = clockDefs.find(d => d.ports.some(p => c.ports.includes(p)));
		if (!def) problems.push(`primary clock ${c.name} (${c.ports.join("/")}) has no create_clock; its period ${c.periodNs} ns comes from the facts.`);
		else if (!Number.isFinite(def.period)) problems.push(`line ${def.line}: create_clock for ${c.name} has no numeric -period.`);
		else if (Math.abs(def.period - c.periodNs) > 1e-6) problems.push(`line ${def.line}: clock ${c.name} is constrained to ${def.period} ns but the approved facts say ${c.periodNs} ns${def.period > c.periodNs ? " (a relaxed period is never accepted)" : ""}.`);
	}
	const known = new Set(spec.clocks.flatMap(c => c.ports));
	for (const d of clockDefs) if (!d.ports.some(p => known.has(p))) problems.push(`line ${d.line}: create_clock on ${d.ports.join(", ") || "an unknown target"} defines a clock the specification does not declare.`);
	return { ok: problems.length === 0, problems, notes };
}

// ---------------------------------------------------------------- report parsers (Vivado 2025.2 formats, captured from a real build)

export const GATES = ["synth", "impl", "timing", "bitstream"];
const num = (s) => { const n = Number(s); return s !== undefined && s !== "" && Number.isFinite(n) ? n : undefined; };

/** Lines the build script prints (column 0 only: the log also echoes the script source, which starts with `#`). */
export function parseAbLog(log) {
	const stages = {}, errors = [], result = {};
	let part, flow;
	for (const raw of log.split(/\r?\n/)) {
		let m;
		if ((m = /^AB_STAGE (\S+) (begin|ok|failed)\s*$/.exec(raw))) stages[m[1]] = m[2];
		else if ((m = /^AB_ERROR (.*)$/.exec(raw))) errors.push(m[1]);
		else if ((m = /^AB_PART (\S+)\s*$/.exec(raw))) part = m[1];
		else if ((m = /^AB_RESULT (.*)$/.exec(raw))) for (const kv of m[1].split(/\s+/)) { const [k, v] = kv.split("="); if (num(v) !== undefined) result[k] = Number(v); }
		else if ((m = /^AB_FLOW (ok|failed)\s*$/.exec(raw))) flow = m[1];
	}
	return { stages, errors, part, result, flow };
}

export function parseRouteStatus(text) {
	const get = (re) => { const m = re.exec(text); return m ? Number(m[1]) : undefined; };
	const routable = get(/# of routable nets\.*\s*:\s*(\d+)/), fully = get(/# of fully routed nets\.*\s*:\s*(\d+)/);
	const routingErrors = get(/# of nets with routing errors\.*\s*:\s*(\d+)/);
	const listed = get(/# of unrouted nets\.*\s*:\s*(\d+)/);
	const unrouted = listed ?? (routable !== undefined && fully !== undefined ? routable - fully : undefined);
	return { unrouted, routingErrors, fullyRouted: unrouted === 0 && routingErrors === 0 };
}

/** Rows of the DRC summary table: `| RULE | Severity | description | count |`. */
/** Why a DRC report cannot be read as clean, or undefined when it holds a recognized violation table. An empty parse alone proves nothing. */
export function drcUnverified(text) {
	const lines = text.split(/\r?\n/);
	const head = lines.findIndex(l => { const c = l.split("|").map(s => s.trim()); return c.length >= 5 && /^severity$/i.test(c[2] ?? ""); });
	if (head < 0) return "no violation table (Rule/Severity header) found";
	if (/^Report DRC\s*$/m.test(text) && !/REPORT DETAILS\r?\n-{3,}/.test(text)) return "the report is truncated before its details section";
	if (lines.slice(head).some(l => /^\+-/.test(l)) && !lines.slice(head + 1).some(l => /^\+-/.test(l))) return "the violation table is truncated (no closing border)";
	return undefined;
}
export function parseDrc(text) {
	const errors = [], criticalWarnings = [];
	let warnings = 0;
	for (const line of text.split(/\r?\n/)) {
		const c = line.split("|").map(s => s.trim());
		if (c.length < 5 || !/^\d+$/.test(c[4] ?? "")) continue;
		const count = Number(c[4]);
		if (/^error$/i.test(c[2])) errors.push({ id: c[1], message: `${c[3]} (${count})` });
		else if (/^critical warning$/i.test(c[2])) criticalWarnings.push({ id: c[1], message: `${c[3]} (${count})` });
		else if (/^warning$/i.test(c[2])) warnings += count;
	}
	const unverified = drcUnverified(text);
	return { errors, criticalWarnings, warnings, ...(unverified ? { unverified } : {}) };
}

/** check_timing categories: { no_clock: 0, no_input_delay: 1, ... } plus the port names listed under each. */
export function parseCheckTiming(text) {
	const counts = {}, ports = {};
	const lines = text.split(/\r?\n/);
	let current;
	for (let i = 0; i < lines.length; i++) {
		const h = /^\d+\.\s+checking (\w+) \((\d+)\)\s*$/.exec(lines[i]);
		if (h) {
			// The table of contents repeats each heading; the section body follows a dashed line.
			if (lines[i + 1] && /^-+$/.test(lines[i + 1].trim())) { current = h[1]; counts[current] = Number(h[2]); ports[current] = []; }
			continue;
		}
		if (current && /^[A-Za-z_][\w./\[\]\\:-]*$/.test(lines[i].trim()) && !/^There\b/.test(lines[i].trim())) ports[current].push(lines[i].trim());
	}
	return { counts, ports };
}

export function parseTimingSummary(text) {
	const out = { clocks: [] };
	const lines = text.split(/\r?\n/);
	const head = lines.findIndex(l => /\bWNS\(ns\)\s+TNS\(ns\)/.test(l));
	if (head >= 0) {
		const names = lines[head].trim().split(/\s{2,}/);
		const row = lines.slice(head + 1, head + 4).find(l => /^\s*(-?\d|NA)/.test(l));
		const vals = row ? row.trim().split(/\s+/) : [];
		if (vals.length === names.length) {
			const at = (n) => num(vals[names.indexOf(n)]);
			Object.assign(out, { wns: at("WNS(ns)"), tns: at("TNS(ns)"), whs: at("WHS(ns)"), ths: at("THS(ns)"), wpws: at("WPWS(ns)") });
		}
	}
	if (/All user specified timing constraints are met\./.test(text)) out.allMet = true;
	else if (/Timing constraints are not met\./.test(text)) out.allMet = false;
	const cs = lines.findIndex(l => /^Clock\s+Waveform\(ns\)\s+Period\(ns\)/.test(l));
	if (cs >= 0) for (const l of lines.slice(cs + 2)) { const m = /^(\S+)\s+\{[^}]*\}\s+(\d+(?:\.\d+)?)\s/.exec(l); if (m) out.clocks.push({ name: m[1], periodNs: Number(m[2]) }); else if (!l.trim()) break; }
	return out;
}

const RESOURCE_ROWS = [["lut", /^(?:CLB|Slice) LUTs\*?$/], ["ff", /^(?:CLB|Slice) Registers$/], ["bram", /^Block RAM Tile$/], ["dsp", /^DSPs$/]];
/** Used counts. Same rows as src/fpga/tool-output parseUtilization, which a unit test compares against. */
export function parseUtilization(text) {
	const out = {};
	for (const line of text.split(/\r?\n/)) {
		const c = line.split("|").map(s => s.trim());
		if (c.length < 4 || !/^\d+(?:\.\d+)?$/.test(c[2] ?? "")) continue;
		for (const [key, re] of RESOURCE_ROWS) if (re.test(c[1]) && out[key] === undefined) out[key] = Number(c[2]);
	}
	return out;
}
const deviceOf = (text) => /^\|\s*Device\s*:\s*(\S+)/m.exec(text)?.[1];

// ---------------------------------------------------------------- freshness (mirrors checkArtifactFresh in clean-start.ts)

export function artifactFresh(file, build, currentInputsHash, knownOldHashes = []) {
	const reasons = [];
	if (build.exitCode !== 0) reasons.push("build_failed");
	if (build.inputsHash !== currentInputsHash) reasons.push("revision_mismatch");
	if (!file?.exists) return { fresh: false, reasons: [...reasons, "artifact_missing"] };
	if (file.size === 0) reasons.push("artifact_empty");
	if (file.mtimeMs < build.startedMs) reasons.push("older_than_build");
	if (file.sha256 && knownOldHashes.includes(file.sha256)) reasons.push("matches_prior_artifact");
	return { fresh: reasons.length === 0, reasons };
}
export function inputsHash(files) {
	const h = createHash("sha256");
	for (const f of [...files].sort((a, b) => a.path < b.path ? -1 : 1)) { h.update(f.path + "\0"); h.update(f.content); h.update("\0"); }
	return h.digest("hex");
}

// ---------------------------------------------------------------- gates

const REQUIRED = {
	synth: ["vivado.log", "post_synth_utilization.rpt"],
	impl: ["vivado.log", "route_status.rpt", "drc.rpt", "utilization.rpt"],
	timing: ["vivado.log", "timing_summary.rpt", "check_timing.rpt"],
	bitstream: ["vivado.log"],
};
const CRITICAL_RE = /^CRITICAL WARNING: \[(Vivado 12-\d+|Constraints [\d-]+|Timing [\d-]+|DRC [\d-]+)\]/;

/** Pure: judge one gate from a build summary, its reports and the artifact on disk. Never throws; every failure is a problem string. */
export function evaluateGate(gate, ctx) {
	const problems = [], notes = [], details = {};
	/** Problems that mean evidence is missing or unreadable, not that a check failed. Each is also in problems. */
	const unverified = [];
	const unv = (m) => { problems.push(m); unverified.push(m); };
	const { spec, summary, reports } = ctx;
	if (!GATES.includes(gate)) return { ok: false, problems: [`unknown gate ${gate}`], notes, details };
	if (!summary) { const m = `no build output exists for this project; the synth gate runs the build, and ${gate} cannot pass without it.`; return { ok: false, problems: [m], unverified: [m], notes, details }; }
	if (summary.inputsHash !== ctx.currentInputsHash) return { ok: false, problems: [`stale build: the sources, constraints or build script changed since build ${summary.id}. Rerun the synth gate; an older result is never accepted.`], notes, details };
	for (const name of REQUIRED[gate]) if (reports[name] === undefined) unv(`missing report ${name}: the build did not produce it, so ${gate} cannot be judged.`);
	const log = parseAbLog(reports["vivado.log"] ?? "");
	details.stages = log.stages;
	const stageOk = (s) => log.stages[s] === "ok";
	const stageFail = (s) => { if (!stageOk(s)) problems.push(`stage ${s} ${log.stages[s] === "failed" ? "failed" : "did not complete"}${log.errors.find(e => e.startsWith(s + ":")) ? ": " + log.errors.find(e => e.startsWith(s + ":")).slice(0, 240) : ""}.`); };
	const logErrors = (reports["vivado.log"] ?? "").split(/\r?\n/).filter(l => /^ERROR: /.test(l)).slice(0, 5);
	const part = (text, label) => { const d = text === undefined ? undefined : deviceOf(text); if (d === undefined) { if (text !== undefined) problems.push(`${label} names no device.`); } else if (d !== spec.part) problems.push(`wrong part: ${label} says ${d}, the approved target is ${spec.part}.`); else details.part = d; };
	const constraint = () => {
		if (ctx.xdc === undefined) { problems.push(`constraint file ${spec.xdc} is missing.`); return; }
		const c = checkConstraints(ctx.xdc, spec);
		for (const p of c.problems) problems.push(`constraints: ${p}`);
		notes.push(...c.notes);
	};

	if (gate === "synth") {
		constraint();
		stageFail("read"); stageFail("synth");
		part(reports["post_synth_utilization.rpt"], "the synthesis report");
		if (log.part !== undefined && log.part !== spec.part) problems.push(`wrong part: the build script reported ${log.part}, the approved target is ${spec.part}.`);
		// A constraint that did not apply is a critical warning during read or synthesis.
		const lines = (reports["vivado.log"] ?? "").split(/\r?\n/);
		const upTo = lines.findIndex(l => /^AB_STAGE synth ok/.test(l));
		const crit = lines.slice(0, upTo < 0 ? lines.length : upTo).filter(l => CRITICAL_RE.test(l));
		details.criticalWarnings = crit.slice(0, 10);
		for (const l of crit.slice(0, 5)) problems.push(`constraint or synthesis critical warning: ${l.slice(0, 200)}`);
		if (!stageOk("synth")) for (const e of logErrors) problems.push(e.slice(0, 240));
	} else if (gate === "impl") {
		for (const s of ["opt", "place", "route"]) stageFail(s);
		// Critical warnings from opt, place, route and write_bitstream (everything after synthesis) are not acceptable either.
		const logLines = (reports["vivado.log"] ?? "").split(/\r?\n/);
		const synthEnd = logLines.findIndex(l => /^AB_STAGE synth ok/.test(l));
		const late = (synthEnd < 0 ? [] : logLines.slice(synthEnd)).filter(l => /^CRITICAL WARNING: /.test(l));
		if (late.length) details.lateCriticalWarnings = late.slice(0, 10);
		for (const l of late.slice(0, 5)) problems.push(`critical warning after synthesis: ${l.slice(0, 200)}`);
		part(reports["utilization.rpt"], "the utilization report");
		if (reports["route_status.rpt"] !== undefined) {
			const r = parseRouteStatus(reports["route_status.rpt"]);
			details.route = r;
			if (r.unrouted === undefined || r.routingErrors === undefined) unv("route_status.rpt has no net counts, so routing completeness cannot be judged.");
			else {
				if (r.unrouted > 0) problems.push(`routing is incomplete: ${r.unrouted} unrouted net(s).`);
				if (r.routingErrors > 0) problems.push(`routing has errors: ${r.routingErrors} net(s) with routing errors.`);
			}
			if (log.result.unrouted !== undefined && log.result.unrouted > 0) problems.push(`the build script counted ${log.result.unrouted} unrouted net(s).`);
		}
		if (reports["drc.rpt"] !== undefined) {
			const d = parseDrc(reports["drc.rpt"]);
			details.drc = d;
			if (d.unverified) unv(`DRC report is unverified: ${d.unverified}, so DRC cleanliness cannot be established.`);
			for (const e of d.errors) problems.push(`DRC error ${e.id}: ${e.message}`);
			for (const w of d.criticalWarnings) problems.push(`DRC critical warning ${w.id}: ${w.message}`);
		}
		if (reports["utilization.rpt"] !== undefined) {
			const used = parseUtilization(reports["utilization.rpt"]);
			details.utilization = used;
			for (const [what, limits] of [["requirement limit", spec.resourceLimits ?? {}], ["plan budget", spec.budget ?? {}]]) for (const [k, limit] of Object.entries(limits)) {
				if (used[k] === undefined) { unv(`utilization report has no ${k.toUpperCase()} row, so the ${what} cannot be verified.`); continue; }
				if (used[k] > limit) problems.push(`resource ${k.toUpperCase()} ${used[k]} exceeds the ${what} ${limit}.`);
			}
			if (!problems.some(p => p.startsWith("resource "))) notes.push(`resources within limits: ${Object.entries(used).map(([k, v]) => `${k.toUpperCase()} ${v}`).join(", ")}.`);
		}
	} else if (gate === "timing") {
		constraint();
		stageFail("route"); stageFail("reports");
		if (reports["check_timing.rpt"] !== undefined) {
			const ct = parseCheckTiming(reports["check_timing.rpt"]);
			details.checkTiming = ct.counts;
			if (!Object.keys(ct.counts).length) unv("check_timing.rpt has no categories, so unconstrained paths cannot be judged.");
			const untimed = new Set(spec.ioUntimed ?? []);
			for (const [cat, n] of Object.entries(ct.counts)) {
				if (n === 0) continue;
				if (cat === "no_input_delay" || cat === "no_output_delay") {
					const listed = ct.ports[cat] ?? [];
					const bad = listed.filter(p => !untimed.has(p.replace(/\[\d+\]$/, "")));
					if (!listed.length || listed.length !== n) problems.push(`check_timing ${cat}: ${n} port(s) reported but ${listed.length} named.`);
					else if (bad.length) problems.push(`check_timing ${cat}: ${bad.join(", ")} ${bad.length > 1 ? "have" : "has"} no I/O delay and the specification does not declare these ports untimed.`);
					else notes.push(`check_timing ${cat}: ${listed.join(", ")} untimed by specification (no I/O timing is declared for them).`);
				} else problems.push(`check_timing ${cat}: ${n} violation(s). ${cat === "no_clock" ? "Registers with no clock are unconstrained paths." : cat === "unconstrained_internal_endpoints" ? "Internal endpoints have no constraint." : ""}`.trim());
			}
		}
		if (reports["timing_summary.rpt"] !== undefined) {
			const t = parseTimingSummary(reports["timing_summary.rpt"]);
			details.timing = { wns: t.wns, whs: t.whs, tns: t.tns, ths: t.ths, wpws: t.wpws, clocks: t.clocks };
			if (t.wns === undefined || t.whs === undefined) unv("timing_summary.rpt has no WNS/WHS values (no timed paths), so slack cannot be judged.");
			else {
				if (t.wns < 0) problems.push(`setup timing fails: WNS ${t.wns} ns (TNS ${t.tns} ns).`);
				if (t.whs < 0) problems.push(`hold timing fails: WHS ${t.whs} ns (THS ${t.ths} ns).`);
				if (t.wpws !== undefined && t.wpws < 0) problems.push(`pulse width fails: WPWS ${t.wpws} ns.`);
				if (log.result.wns !== undefined && Math.abs(log.result.wns - t.wns) > 0.002) problems.push(`inconsistent evidence: the build script reported WNS ${log.result.wns} ns but the report says ${t.wns} ns.`);
				if (log.result.whs !== undefined && Math.abs(log.result.whs - t.whs) > 0.002) problems.push(`inconsistent evidence: the build script reported WHS ${log.result.whs} ns but the report says ${t.whs} ns.`);
			}
			if (t.allMet === false) problems.push("the report states timing constraints are not met.");
			for (const c of spec.clocks) {
				const got = t.clocks.find(x => x.name === c.name) ?? t.clocks.find(x => Math.abs(x.periodNs - c.periodNs) < 1e-6);
				if (!got) problems.push(`required clock ${c.name} (${c.periodNs} ns) is not in the timing report's clock summary: it is unconstrained.`);
				else if (Math.abs(got.periodNs - c.periodNs) > 5e-4) problems.push(`clock ${c.name} was timed at ${got.periodNs} ns but the approved period is ${c.periodNs} ns.`);
				else notes.push(`clock ${c.name} timed at ${got.periodNs} ns (approved ${c.periodNs} ns).`);
			}
		}
	} else if (gate === "bitstream") {
		stageFail("bitstream");
		if (log.flow !== "ok") problems.push(`the build flow did not finish (${log.flow ?? "no AB_FLOW line"}).`);
		if (summary.timedOut) problems.push("the build timed out.");
		const fresh = artifactFresh(ctx.bit ?? { exists: false }, summary, ctx.currentInputsHash, ctx.knownOldHashes);
		details.freshness = fresh;
		if (!fresh.fresh) problems.push(`bitstream ${summary.bit} is not a fresh artifact of this build: ${fresh.reasons.join(", ")}.`);
		else { details.bit = { path: summary.bit, bytes: ctx.bit.size, sha256: ctx.bit.sha256 }; notes.push(`bitstream ${summary.bit}: ${ctx.bit.size} bytes, sha256 ${ctx.bit.sha256?.slice(0, 16)}, written ${Math.round((ctx.bit.mtimeMs - summary.startedMs) / 1000)} s after the build started.`); }
		if (!stageOk("bitstream")) for (const e of logErrors) problems.push(e.slice(0, 240));
		// The .bit header names the design and the device it was built for.
		if (ctx.bit?.exists && ctx.bit.size > 0) {
			const dev = /xc[a-z0-9]+-[a-z0-9-]+/.exec(ctx.bit.header ?? "")?.[0];
			if (!dev) problems.push("the bitstream header names no device, so its target cannot be confirmed.");
			else if (dev !== spec.part) problems.push(`wrong part: the bitstream header says ${dev}, the approved target is ${spec.part}.`);
			if (ctx.bit.header !== undefined && !ctx.bit.header.includes(spec.top)) problems.push(`the bitstream header does not name the top module ${spec.top}.`);
		}
	}
	return { ok: problems.length === 0, problems, unverified, notes, details };
}

// ---------------------------------------------------------------- driver: node checks/impl_gate.mjs <gate>

const readIf = (p) => existsSync(p) ? readFileSync(p, "utf8") : undefined;
export function currentInputs(spec, cwd = ".") {
	const files = [...spec.sources, spec.xdc, spec.tcl, "checks/build.json"].map(path => ({ path, content: existsSync(join(cwd, path)) ? readFileSync(join(cwd, path)) : "" }));
	return inputsHash(files);
}
function vivadoCommand() {
	const exe = process.env.FACTORY_VIVADO ?? (existsSync("C:/AMDDesignTools/2025.2/Vivado/bin/vivado.bat") ? "C:/AMDDesignTools/2025.2/Vivado/bin/vivado.bat" : "vivado");
	return { exe, bat: process.platform === "win32" && /\.bat$/i.test(exe) };
}
/** Run the batch flow into a fresh folder and record what happened. Never reuses an old folder. */
export function runBuild(spec, cwd = process.cwd(), exec = spawnSync) {
	const id = `b${Date.now()}`;
	const root = cwd.replace(/\\/g, "/");
	const outDir = `${root}/${spec.buildDir}/${id}`;
	mkdirSync(outDir, { recursive: true });
	const bit = `${outDir}/${spec.top}.bit`;
	const { exe, bat } = vivadoCommand();
	const args = ["-mode", "batch", "-nojournal", "-log", `${outDir}/vivado.log`, "-source", `${root}/${spec.tcl}`, "-tclargs", root, outDir, bit];
	const startedMs = Date.now();
	const r = bat ? exec("cmd.exe", ["/d", "/s", "/c", `"${[exe, ...args].map(a => `"${a}"`).join(" ")}"`], { cwd: outDir, encoding: "utf8", timeout: spec.timeoutSec * 1000, windowsHide: true, windowsVerbatimArguments: true, stdio: ["ignore", "ignore", "pipe"], maxBuffer: 16 << 20 })
		: exec(exe, args, { cwd: outDir, encoding: "utf8", timeout: spec.timeoutSec * 1000, windowsHide: true, stdio: ["ignore", "ignore", "pipe"], maxBuffer: 16 << 20 });
	const finishedMs = Date.now();
	const summary = {
		schema: 1, id, startedMs, finishedMs, elapsedSec: Math.round((finishedMs - startedMs) / 1000), exitCode: r.status ?? null, timedOut: r.error?.code === "ETIMEDOUT",
		inputsHash: currentInputs(spec, cwd), outDir: `${spec.buildDir}/${id}`, bit: `${spec.buildDir}/${id}/${spec.top}.bit`, vivado: exe,
		...(r.error && r.error.code !== "ETIMEDOUT" ? { error: String(r.error.message) } : {}),
	};
	writeFileSync(join(outDir, "summary.json"), JSON.stringify(summary, null, "\t") + "\n");
	writeFileSync(join(cwd, spec.buildDir, "latest.json"), JSON.stringify({ id }) + "\n");
	return summary;
}
export function loadLatest(spec, cwd = process.cwd()) {
	const p = join(cwd, spec.buildDir, "latest.json");
	if (!existsSync(p)) return undefined;
	try {
		const { id } = JSON.parse(readFileSync(p, "utf8"));
		if (!/^b\d+$/.test(id)) return undefined;
		const dir = join(cwd, spec.buildDir, id);
		const summary = JSON.parse(readFileSync(join(dir, "summary.json"), "utf8"));
		return { summary, dir };
	} catch { return undefined; }
}
export function collectContext(spec, cwd = process.cwd()) {
	const latest = loadLatest(spec, cwd);
	const reports = {};
	let bit;
	if (latest) {
		for (const f of readdirSync(latest.dir)) if (/\.(rpt|log)$/.test(f)) reports[f] = readFileSync(join(latest.dir, f), "utf8");
		const p = join(cwd, latest.summary.bit);
		if (existsSync(p)) { const st = statSync(p); { const buf = readFileSync(p); bit = { exists: true, size: st.size, mtimeMs: st.mtimeMs, sha256: createHash("sha256").update(buf).digest("hex"), header: buf.subarray(0, 400).toString("latin1") }; } } else bit = { exists: false };
	}
	return { spec, summary: latest?.summary, reports, xdc: readIf(join(cwd, spec.xdc)), bit, currentInputsHash: currentInputs(spec, cwd) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const gate = process.argv[2] ?? "";
	if (!GATES.includes(gate) || !existsSync("checks/build.json")) { console.error(`ERROR: no frozen build spec, or unknown gate "${gate}".`); process.exit(1); }
	const spec = JSON.parse(readFileSync("checks/build.json", "utf8"));
	let ctx = collectContext(spec);
	if (gate === "synth" && (!ctx.summary || ctx.summary.inputsHash !== ctx.currentInputsHash)) {
		// Judge the constraints before spending minutes in Vivado. An illegal constraint file never reaches the tool.
		const pre = ctx.xdc === undefined ? { ok: false, problems: [`constraint file ${spec.xdc} is missing.`], notes: [] } : checkConstraints(ctx.xdc, spec);
		if (!pre.ok) { for (const p of pre.problems) console.log("ERROR: constraints: " + p); console.log("ERROR: Vivado was not started because the constraints failed the check."); process.exit(1); }
		const s = runBuild(spec);
		console.log(`BUILD ${s.id}: exit ${s.exitCode}${s.timedOut ? " (timed out)" : ""} in ${s.elapsedSec} s`);
		ctx = collectContext(spec);
	}
	const v = evaluateGate(gate, ctx);
	for (const n of v.notes) console.log(n);
	for (const p of v.problems) console.log("ERROR: " + p);
	if (!v.ok) process.exit(1);
	console.log(`IMPL_GATE ok gate=${gate} build=${ctx.summary.id}`);
}
