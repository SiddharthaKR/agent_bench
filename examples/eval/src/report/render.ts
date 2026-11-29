import { codeWindow, highlightSignalAssignments } from "./analyze.ts";
import type { RenderOptions, ReportData, TaskRecord } from "./types.ts";

export function escapeHtml(value: string): string {
	return value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");
}

function fmtNum(value: number | undefined, digits = 1): string {
	if (value === undefined || !Number.isFinite(value)) return "n/a";
	return value.toFixed(digits);
}

function fmtInt(value: number | undefined): string {
	if (value === undefined || !Number.isFinite(value)) return "n/a";
	return String(Math.round(value));
}

function cardId(rec: TaskRecord): string {
	const safe = `${rec.suite}-${rec.task}-${rec.attempt}`.replace(/[^A-Za-z0-9_-]/g, "_");
	return `fail-${safe}`;
}

function renderCodeBlock(rec: TaskRecord): string {
	const code = rec.answerCode ?? "";
	if (!code.trim()) return `<p class="muted">No answer file saved.</p>`;
	const allLines = code.split(/\r?\n/);
	const signalHits = rec.mismatchSignal ? new Set(highlightSignalAssignments(code, rec.mismatchSignal)) : new Set<number>();

	let windowHtml = "";
	if (rec.errorLine && rec.errorLine > 0) {
		const win = codeWindow(code, rec.errorLine, 10);
		const rows = win.lines.map((l) => {
			const cls = l.highlight ? "line hl-err" : signalHits.has(l.lineNumber) ? "line hl-sig" : "line";
			return `<div class="${cls}"><span class="ln">${l.lineNumber}</span><code>${escapeHtml(l.text)}</code></div>`;
		}).join("\n");
		windowHtml = `<div class="code-box"><div class="code-title">Code around line ${rec.errorLine}</div><pre class="code-lines">${rows}</pre></div>`;
	} else if (signalHits.size > 0) {
		const firstHit = [...signalHits][0]!;
		const win = codeWindow(code, firstHit, 10);
		const rows = win.lines.map((l) => {
			const cls = signalHits.has(l.lineNumber) ? "line hl-sig" : "line";
			return `<div class="${cls}"><span class="ln">${l.lineNumber}</span><code>${escapeHtml(l.text)}</code></div>`;
		}).join("\n");
		windowHtml = `<div class="code-box"><div class="code-title">Assignments to ${escapeHtml(rec.mismatchSignal ?? "")}</div><pre class="code-lines">${rows}</pre></div>`;
	}

	const fullRows = allLines.map((line, i) => {
		const ln = i + 1;
		const cls = rec.errorLine === ln ? "line hl-err" : signalHits.has(ln) ? "line hl-sig" : "line";
		return `<div class="${cls}"><span class="ln">${ln}</span><code>${escapeHtml(line)}</code></div>`;
	}).join("\n");

	return `${windowHtml}<details class="full-code"><summary>Full answer (${allLines.length} lines)</summary><pre class="code-lines">${fullRows}</pre></details>`;
}

function renderFailureCard(rec: TaskRecord): string {
	const id = cardId(rec);
	const stepsHtml = rec.traceSteps.length > 0
		? `<div class="trace-box"><div class="code-title">What the agent tried (${rec.repairRounds} repair rounds)</div><ul class="steps">${rec.traceSteps.map((s) =>
			`<li class="${s.ok ? "step-ok" : "step-bad"}"><span class="badge ${s.ok ? "pass" : "fail"}">${s.ok ? "ok" : "fail"}</span> <strong>${escapeHtml(s.tool)}</strong> ${escapeHtml(s.target)} <span class="muted">${escapeHtml(s.summary)}</span></li>`,
		).join("")}</ul></div>`
		: "";

	const traceLink = rec.tracePath
		? `<p class="muted">Trace: <code>${escapeHtml(rec.tracePath)}</code></p>`
		: "";

	return `<details class="fail-card" id="${escapeHtml(id)}">
<summary>
	<span class="badge fail">${escapeHtml(rec.failureType ?? "other")}</span>
	<span class="badge cat">${escapeHtml(rec.failureCategory ?? "other")}</span>
	<strong>${escapeHtml(rec.suite)} / ${escapeHtml(rec.task)}</strong>
	<span class="muted">${escapeHtml(rec.server)} · ${escapeHtml(rec.mode)} · #${rec.attempt}</span>
	<span class="err-preview">${escapeHtml(rec.firstError ?? rec.verdict)}</span>
</summary>
<div class="card-body">
	<p><strong>Error:</strong> <code>${escapeHtml(rec.firstError ?? rec.verdict)}</code></p>
	${rec.finishedModel && rec.finishedModel !== rec.model ? `<p><strong>Finished model:</strong> ${escapeHtml(rec.finishedModel)}</p>` : ""}
	${rec.errorHint ? `<p class="hint"><strong>Hint:</strong> ${escapeHtml(rec.errorHint)}</p>` : ""}
	${rec.mismatchDetail ? `<p><strong>Mismatch:</strong> ${escapeHtml(rec.mismatchDetail)}</p>` : ""}
	${renderCodeBlock(rec)}
	${stepsHtml}
	${traceLink}
</div>
</details>`;
}

export function renderHtmlReport(data: ReportData, options: RenderOptions = {}): string {
	const noHeldout = Boolean(options.noHeldoutDetails);
	const maxCards = options.maxFailureCards ?? 400;

	const summaryRowsHtml = data.summary.map((s) => `<tr>
	<td>${escapeHtml(s.suite)}</td>
	<td>${escapeHtml(s.server)}</td>
	<td>${escapeHtml(s.model)}</td>
	<td><span class="badge">${escapeHtml(s.mode)}</span></td>
	<td class="num">${s.runs}</td>
	<td class="num">${s.firstTryPassed} / ${s.total} (${fmtNum(s.firstTryPct)}%)</td>
	<td class="num"><strong>${s.passed} / ${s.total}</strong> (${fmtNum(s.passPct)}%)</td>
	<td class="num">${fmtNum(s.passAt1Pct)}%</td>
	<td class="num">${s.failures.compile}</td>
	<td class="num">${s.failures.mismatch}</td>
	<td class="num">${s.failures.timeout}</td>
	<td class="num">${s.failures.noAnswer}</td>
	<td class="num">${s.failures.limit}</td>
	<td class="num">${s.failures.other}</td>
	<td class="num">${fmtNum(s.meanSeconds)}</td>
	<td class="num">${fmtNum(s.medianSeconds)}</td>
	<td class="num">${fmtNum(s.p95Seconds)}</td>
	<td class="num">${fmtNum(s.medianTtftS, 2)}</td>
	<td class="num">${fmtNum(s.medianGenTokPerSec)}</td>
	<td class="num">${fmtNum(s.meanModelCalls)}</td>
	<td class="num">${fmtNum(s.meanToolCalls)}</td>
	<td class="num">${fmtInt(s.meanTokensIn)}</td>
	<td class="num">${fmtInt(s.meanTokensOut)}</td>
	<td class="num">${fmtInt(s.tokPerPass)}</td>
	<td class="num">${fmtInt(s.meanTokPerPassAttempt)}</td>
	<td class="num">${s.runaways !== undefined ? s.runaways : "n/a"}</td>
	<td class="num">${s.flipCount}</td>
	<td class="num">${s.fixedByLoopCount !== undefined ? `${s.fixedByLoopCount} (${fmtNum(s.fixedByLoopPct)}%)` : "—"}</td>
</tr>`).join("\n");

	const flippedGroups = data.summary.filter((s) => s.flippedTasks.length > 0);
	const flipsBlockHtml = flippedGroups.length > 0
		? `<details class="fail-card"><summary><strong>Flips across repeats (${flippedGroups.reduce((a, s) => a + s.flipCount, 0)} tasks)</strong></summary><div class="card-body"><ul>${flippedGroups.map((s) => `<li><strong>${escapeHtml(s.suite)} / ${escapeHtml(s.server)} / ${escapeHtml(s.mode)}:</strong> ${s.flippedTasks.map(escapeHtml).join(", ")}</li>`).join("")}</ul></div></details>`
		: "";

	const deltaRowsHtml = data.deltas.map((d) => {
		const sign = d.passDelta > 0 ? "+" : "";
		const cls = d.passDelta > 0 ? "pass-text" : d.passDelta < 0 ? "fail-text" : "";
		const ftSign = d.firstTryDelta > 0 ? "+" : "";
		const ftCls = d.firstTryDelta > 0 ? "pass-text" : d.firstTryDelta < 0 ? "fail-text" : "";
		return `<tr>
	<td>${escapeHtml(d.suite)}</td>
	<td>${escapeHtml(d.server)}</td>
	<td class="num">${d.rawPassed} / ${d.rawTotal}</td>
	<td class="num">${d.harnessPassed} / ${d.harnessTotal}</td>
	<td class="num ${cls}"><strong>${sign}${d.passDelta}</strong></td>
	<td class="num ${ftCls}">${ftSign}${d.firstTryDelta}</td>
	<td class="num">${d.timeRatio !== undefined ? `${d.timeRatio.toFixed(2)}×` : "n/a"}</td>
	<td class="num">${d.tokPerPassRatio !== undefined ? `${d.tokPerPassRatio.toFixed(2)}×` : "n/a"}</td>
</tr>`;
	}).join("\n");

	const pairedRowsHtml = (data.paired ?? []).map((p) => {
		const netSign = p.netDelta > 0 ? "+" : "";
		const netCls = p.netDelta > 0 ? "pass-text" : p.netDelta < 0 ? "fail-text" : "";
		const hideLists = p.level === "held-out" || noHeldout;
		const unmatchedTitle = !hideLists && p.unmatchedTasks?.length ? ` title="${escapeHtml(p.unmatchedTasks.join(", "))}"` : "";
		const skippedTitle = !hideLists && p.skippedTasks?.length ? ` title="${escapeHtml(p.skippedTasks.join(", "))}"` : "";
		const winsTitle = !hideLists && p.winTasks?.length ? ` title="${escapeHtml(p.winTasks.join(", "))}"` : "";
		const lossTitle = !hideLists && p.lossTasks?.length ? ` title="${escapeHtml(p.lossTasks.join(", "))}"` : "";
		return `<tr>
	<td>${escapeHtml(p.suite)}</td>
	<td>${escapeHtml(p.level)}</td>
	<td>${escapeHtml(p.server)}</td>
	<td>${escapeHtml(p.model)}</td>
	<td class="num">${p.pairedTotal}</td>
	<td class="num">${p.bothPassed}</td>
	<td class="num">${p.bothFailed}</td>
	<td class="num pass-text"${winsTitle}>+${p.wins}</td>
	<td class="num fail-text"${lossTitle}>-${p.losses}</td>
	<td class="num ${netCls}"><strong>${netSign}${p.netDelta}</strong></td>
	<td class="num"${unmatchedTitle}>${p.unmatchedBaseline} raw / ${p.unmatchedCandidate} harness</td>
	<td class="num"${skippedTitle}>${p.skipped}</td>
</tr>`;
	}).join("\n");

	const topCatHtml = data.topCategories.map((c) => {
		const top = c.counts.slice(0, 6).map((x) => `${escapeHtml(x.category)} (${x.count})`).join(", ");
		return `<tr><td>${escapeHtml(c.suite)}</td><td>${escapeHtml(c.mode)}</td><td class="num">${c.totalFailures}</td><td>${top || "None"}</td></tr>`;
	}).join("\n");

	const taskRowsHtml = data.records.map((r) => {
		const hideDetails = noHeldout && r.level === "held-out";
		const errText = hideDetails ? "(omitted: held-out)" : (r.firstError ?? "");
		const linkHtml = !r.pass && !hideDetails
			? `<a href="#${escapeHtml(cardId(r))}" onclick="openCard('${escapeHtml(cardId(r))}')">${escapeHtml(r.task)}</a>`
			: escapeHtml(r.task);
		return `<tr data-suite="${escapeHtml(r.suite)}" data-mode="${escapeHtml(r.mode)}" data-ftype="${escapeHtml(r.pass ? "pass" : (r.failureType ?? "other"))}">
	<td>${escapeHtml(r.suite)}</td>
	<td>${linkHtml}</td>
	<td>${escapeHtml(r.level)}</td>
	<td>${escapeHtml(r.server)}</td>
	<td>${escapeHtml(r.finishedModel && r.finishedModel !== r.model ? `${r.model} → ${r.finishedModel}` : (r.finishedModel ?? r.model))}</td>
	<td>${escapeHtml(r.mode)}</td>
	<td class="num">${r.attempt}</td>
	<td><span class="badge ${r.pass ? "pass" : "fail"}">${r.pass ? "PASS" : "FAIL"}</span></td>
	<td>${escapeHtml(r.pass ? "" : (r.failureType ?? "other"))}</td>
	<td class="err-col">${escapeHtml(errText)}</td>
	<td class="num">${fmtNum(r.seconds)}</td>
	<td class="num">${r.modelCalls ?? ""}</td>
	<td class="num">${r.toolCalls ?? ""}</td>
	<td class="num">${r.tokensIn ?? ""}</td>
	<td class="num">${r.tokensOut ?? ""}</td>
	<td class="num">${r.repairRounds}</td>
	<td class="num">${fmtNum(r.ttftS, 2)}</td>
	<td class="num">${fmtNum(r.genTokPerSec)}</td>
	<td>${r.firstTryPass ? "yes" : "no"}</td>
	<td>${r.runaway === undefined ? "n/a" : r.runaway ? "yes" : "no"}</td>
</tr>`;
	}).join("\n");

	const allFailed = data.records
		.filter((r) => !r.pass && !(noHeldout && r.level === "held-out"))
		.sort((a, b) => b.when.localeCompare(a.when));
	const shownFailed = allFailed.slice(0, maxCards);
	const omittedCount = allFailed.length - shownFailed.length;
	const failureCardsHtml = shownFailed.map(renderFailureCard).join("\n");

	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Evaluation Report</title>
<style>
:root {
	--bg: #f7f7f6; --card: #ffffff; --ink: #0f0f0f; --muted: #6b6b6b; --line: #e2e2e0;
	--acc: #4D7C0F; --tint: #eff5e6; --okb: #e1f1f6; --ok: #0b5f7a;
	--warnb: #fdf1dc; --warn: #7a4a00; --badb: #fcebdd; --bad: #a63a0c;
	--sans: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
	--mono: ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", monospace;
}
@media (prefers-color-scheme: dark) {
	:root {
		--bg: #0F1115; --card: #13161B; --ink: #D6DAE1; --muted: #8C93A1; --line: #23272F;
		--acc: #9BC45A; --tint: #26331c; --okb: #0f2e38; --ok: #7cc7de;
		--warnb: #3a2a0a; --warn: #edb55a; --badb: #3d1d0e; --bad: #f08a5d;
	}
}
* { box-sizing: border-box; }
body { margin: 0; padding: 24px; background: var(--bg); color: var(--ink); font-family: var(--sans); font-size: 13px; line-height: 1.45; }
h1, h2 { margin: 0 0 12px; font-weight: 600; }
h1 { font-size: 20px; border-bottom: 2px solid var(--acc); padding-bottom: 8px; }
h2 { font-size: 15px; margin-top: 24px; }
.meta { color: var(--muted); margin-bottom: 16px; }
.table-wrap { overflow-x: auto; background: var(--card); border: 1px solid var(--line); border-radius: 6px; margin-bottom: 16px; }
table { width: 100%; border-collapse: collapse; }
th, td { padding: 6px 8px; border-bottom: 1px solid var(--line); text-align: left; white-space: nowrap; }
th { background: var(--tint); font-weight: 600; cursor: pointer; user-select: none; }
td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
td.err-col { max-width: 320px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--mono); font-size: 12px; }
.badge { display: inline-block; padding: 1px 6px; border-radius: 4px; font-size: 11px; font-weight: 600; background: var(--line); }
.badge.pass { background: var(--okb); color: var(--ok); }
.badge.fail { background: var(--badb); color: var(--bad); }
.badge.cat { background: var(--warnb); color: var(--warn); }
.pass-text { color: var(--ok); }
.fail-text { color: var(--bad); }
.controls { display: flex; gap: 12px; flex-wrap: wrap; margin-bottom: 10px; align-items: center; }
select { background: var(--card); color: var(--ink); border: 1px solid var(--line); border-radius: 4px; padding: 4px 8px; }
.fail-card { background: var(--card); border: 1px solid var(--line); border-radius: 6px; margin-bottom: 8px; padding: 8px 12px; }
.fail-card summary { cursor: pointer; display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.err-preview { font-family: var(--mono); font-size: 12px; color: var(--muted); }
.card-body { margin-top: 10px; border-top: 1px solid var(--line); padding-top: 10px; }
.code-box { margin: 8px 0; }
.code-title { font-size: 12px; font-weight: 600; color: var(--muted); margin-bottom: 4px; }
.code-lines { margin: 0; padding: 8px; background: var(--bg); border: 1px solid var(--line); border-radius: 4px; font-family: var(--mono); font-size: 12px; overflow-x: auto; }
.line { display: flex; gap: 10px; }
.line .ln { color: var(--muted); min-width: 3ch; text-align: right; user-select: none; }
.line.hl-err { background: var(--badb); }
.line.hl-sig { background: var(--warnb); }
.steps { list-style: none; padding: 0; margin: 6px 0; font-family: var(--mono); font-size: 12px; }
.steps li { padding: 2px 0; }
.hint { background: var(--warnb); color: var(--warn); padding: 6px 8px; border-radius: 4px; }
.muted { color: var(--muted); }
a { color: var(--acc); text-decoration: none; }
a:hover { text-decoration: underline; }
</style>
</head>
<body>
<h1>Evaluation Report</h1>
<div class="meta">Generated: ${escapeHtml(data.generatedAt)} · Tasks: ${data.records.length}${noHeldout ? " · Held-out failure details omitted" : ""}</div>

<h2>1. Summary</h2>
<div class="table-wrap">
<table>
<thead><tr>
	<th>Suite</th><th>Server</th><th>Model</th><th>Mode</th><th class="num">Runs</th>
	<th class="num">1st try</th><th class="num">After repair</th><th class="num">pass@1</th>
	<th class="num">Compile</th><th class="num">Mismatch</th><th class="num">Timeout</th><th class="num">No-ans</th><th class="num">Limit</th><th class="num">Other</th>
	<th class="num">Mean s</th><th class="num">Med s</th><th class="num">P95 s</th>
	<th class="num">TTFT s</th><th class="num">Gen tok/s</th>
	<th class="num">Model calls</th><th class="num">Tool calls</th><th class="num">Tok in</th><th class="num">Tok out</th>
	<th class="num">Tok/pass</th><th class="num">Mean tok/pass</th><th class="num">Runaways</th><th class="num">Flips</th>
	<th class="num">Fixed by loop</th>
</tr></thead>
<tbody>
${summaryRowsHtml || '<tr><td colspan="28" class="muted">No runs found.</td></tr>'}
</tbody>
</table>
</div>
${flipsBlockHtml}

${data.deltas.length ? `<h2>Raw vs Harness</h2>
<div class="table-wrap">
<table>
<thead><tr><th>Suite</th><th>Server</th><th class="num">Raw</th><th class="num">Harness</th><th class="num">Delta</th><th class="num">1st-try Δ</th><th class="num">Time ×</th><th class="num">Tok/pass ×</th></tr></thead>
<tbody>${deltaRowsHtml}</tbody>
</table>
</div>` : ""}

${(data.paired?.length ?? 0) > 0 ? `<h2>Paired wins &amp; losses (Raw → Harness)</h2>
<div class="table-wrap">
<table>
<thead><tr><th>Suite</th><th>Split</th><th>Server</th><th>Model</th><th class="num">Paired</th><th class="num">Both pass</th><th class="num">Both fail</th><th class="num">Wins</th><th class="num">Losses</th><th class="num">Net Δ</th><th class="num">Unmatched</th><th class="num">Skipped</th></tr></thead>
<tbody>${pairedRowsHtml}</tbody>
</table>
</div>` : ""}

${data.topCategories.length ? `<h2>Top failure kinds</h2>
<div class="table-wrap">
<table>
<thead><tr><th>Suite</th><th>Mode</th><th class="num">Failures</th><th>Top kinds</th></tr></thead>
<tbody>${topCatHtml}</tbody>
</table>
</div>` : ""}

<h2>2. Per-task results</h2>
<div class="controls">
	<label>Suite: <select id="f-suite" onchange="applyFilters()"><option value="">All</option></select></label>
	<label>Mode: <select id="f-mode" onchange="applyFilters()"><option value="">All</option></select></label>
	<label>Failure: <select id="f-type" onchange="applyFilters()"><option value="">All</option><option value="pass">pass</option><option value="compile">compile</option><option value="mismatch">mismatch</option><option value="timeout">timeout</option><option value="no-answer">no-answer</option><option value="limit">limit</option><option value="other">other</option></select></label>
</div>
<div class="table-wrap">
<table id="tasks-table">
<thead><tr>
	<th onclick="sortCol(0)">Suite</th><th onclick="sortCol(1)">Task</th><th onclick="sortCol(2)">Level</th>
	<th onclick="sortCol(3)">Server</th><th onclick="sortCol(4)">Model</th><th onclick="sortCol(5)">Mode</th>
	<th class="num" onclick="sortCol(6, true)">Attempt</th><th onclick="sortCol(7)">Pass</th><th onclick="sortCol(8)">Failure type</th>
	<th onclick="sortCol(9)">First error</th><th class="num" onclick="sortCol(10, true)">Seconds</th>
	<th class="num" onclick="sortCol(11, true)">Model calls</th><th class="num" onclick="sortCol(12, true)">Tool calls</th>
	<th class="num" onclick="sortCol(13, true)">Tok in</th><th class="num" onclick="sortCol(14, true)">Tok out</th>
	<th class="num" onclick="sortCol(15, true)">Repair rounds</th>
	<th class="num" onclick="sortCol(16, true)">TTFT s</th><th class="num" onclick="sortCol(17, true)">Gen tok/s</th>
	<th onclick="sortCol(18)">1st try</th><th onclick="sortCol(19)">Runaway</th>
</tr></thead>
<tbody>
${taskRowsHtml}
</tbody>
</table>
</div>

<h2>3. Failure details (${shownFailed.length}${omittedCount > 0 ? ` shown, ${omittedCount} omitted` : ""})</h2>
${failureCardsHtml || '<p class="muted">No failure details to display.</p>'}

<script>
(function() {
	var tbody = document.querySelector("#tasks-table tbody");
	if (!tbody) return;
	var suites = new Set(), modes = new Set();
	for (var r of tbody.rows) { suites.add(r.dataset.suite); modes.add(r.dataset.mode); }
	var fs = document.getElementById("f-suite"), fm = document.getElementById("f-mode");
	for (var s of [...suites].sort()) fs.add(new Option(s, s));
	for (var m of [...modes].sort()) fm.add(new Option(m, m));
})();
function applyFilters() {
	var s = document.getElementById("f-suite").value;
	var m = document.getElementById("f-mode").value;
	var t = document.getElementById("f-type").value;
	for (var r of document.querySelectorAll("#tasks-table tbody tr")) {
		var show = (!s || r.dataset.suite === s) && (!m || r.dataset.mode === m) && (!t || r.dataset.ftype === t);
		r.style.display = show ? "" : "none";
	}
}
var sortDir = {};
function sortCol(idx, numeric) {
	var tbody = document.querySelector("#tasks-table tbody");
	var rows = [...tbody.rows];
	var dir = sortDir[idx] = -(sortDir[idx] || -1);
	rows.sort(function(a, b) {
		var av = a.cells[idx].textContent.trim();
		var bv = b.cells[idx].textContent.trim();
		if (numeric) {
			var an = parseFloat(av) || 0, bn = parseFloat(bv) || 0;
			return (an - bn) * dir;
		}
		return av.localeCompare(bv) * dir;
	});
	for (var r of rows) tbody.appendChild(r);
}
function openCard(id) {
	var el = document.getElementById(id);
	if (el) el.open = true;
}
</script>
</body>
</html>`;
}

function csvCell(value: string | number | boolean | undefined): string {
	const s = value === undefined ? "" : String(value);
	return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

export function renderTasksCsv(records: TaskRecord[]): string {
	const header = "suite,task,level,server,model,mode,attempt,pass,failure_type,first_error,seconds,model_calls,tool_calls,tokens_in,tokens_out,repair_rounds,ttft_s,gen_tok_s,first_try_pass,runaway";
	const rows = records.map((r) => [
		r.suite,
		r.task,
		r.level,
		r.server,
		r.model,
		r.mode,
		r.attempt,
		r.pass,
		r.pass ? "" : (r.failureType ?? "other"),
		r.firstError ?? "",
		r.seconds.toFixed(2),
		r.modelCalls ?? "",
		r.toolCalls ?? "",
		r.tokensIn ?? "",
		r.tokensOut ?? "",
		r.repairRounds,
		r.ttftS !== undefined ? r.ttftS.toFixed(3) : "",
		r.genTokPerSec !== undefined ? r.genTokPerSec.toFixed(1) : "",
		r.firstTryPass,
		r.runaway ?? "",
	].map(csvCell).join(","));
	return [header, ...rows].join("\n") + "\n";
}
