/**
 * Formatters for hardware/serving performance results: CSV, Markdown, and
 * self-contained HTML with inline SVG bar charts.
 */

export function escapeHtml(value) {
	return String(value ?? "")
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

function csvCell(value) {
	const str = value === null || value === undefined ? "" : String(value);
	if (/[",\r\n]/.test(str)) return `"${str.replace(/"/g, '""')}"`;
	return str;
}

function fmtNum(val, digits = 1) {
	if (val === null || val === undefined || !Number.isFinite(val)) return "—";
	return val.toFixed(digits);
}

function fmtSizeLabel(tokens) {
	return tokens >= 1000 ? `${Math.round(tokens / 1000)}k` : String(tokens);
}

export function formatResultsCsv(results) {
	const header = [
		"server",
		"test",
		"size",
		"concurrency",
		"ok",
		"skipped",
		"reason_or_error",
		"approx",
		"median_ms",
		"p90_ms",
		"median_tok_s",
		"p90_tok_s",
		"median_per_req_tok_s",
		"p90_per_req_tok_s",
	];
	const rows = [header.join(",")];

	for (const s of results.servers) {
		rows.push([
			s.name, "ttft", "", 1, s.ttft.ok, false, s.ttft.error ?? "", false,
			fmtNum(s.ttft.medianMs, 2), fmtNum(s.ttft.p90Ms, 2), "", "", "", "",
		].map(csvCell).join(","));

		rows.push([
			s.name, "decode", "", 1, s.decode.ok, false, s.decode.error ?? "", Boolean(s.decode.approx),
			"", "", fmtNum(s.decode.medianTokPerSec, 2), fmtNum(s.decode.p90TokPerSec, 2), "", "",
		].map(csvCell).join(","));

		for (const p of s.prefill) {
			rows.push([
				s.name, "prefill", p.targetTokens, 1, Boolean(p.ok), Boolean(p.skipped),
				p.skipped ? (p.reason ?? "skipped") : (p.error ?? ""), Boolean(p.approx),
				fmtNum(p.medianMs, 2), fmtNum(p.p90Ms, 2),
				fmtNum(p.medianTokPerSec, 2), fmtNum(p.p90TokPerSec, 2), "", "",
			].map(csvCell).join(","));
		}

		for (const c of s.concurrency) {
			rows.push([
				s.name, "concurrency", "", c.level, Boolean(c.ok), false, c.error ?? "", Boolean(c.approx),
				"", "",
				fmtNum(c.medianTotalTokPerSec, 2), fmtNum(c.p90TotalTokPerSec, 2),
				fmtNum(c.medianPerReqTokPerSec, 2), fmtNum(c.p90PerReqTokPerSec, 2),
			].map(csvCell).join(","));
		}
	}

	return rows.join("\n") + "\n";
}

function buildTableRows(results) {
	const servers = results.servers;
	const prefillSizes = [...new Set(servers.flatMap((s) => s.prefill.map((p) => p.targetTokens)))].sort((a, b) => a - b);
	const concLevels = [...new Set(servers.flatMap((s) => s.concurrency.map((c) => c.level)))].sort((a, b) => a - b);

	const rows = [];
	const pushRow = (label, fn) => rows.push({ label, cells: servers.map(fn) });

	pushRow("Model", (s) => s.modelInfo?.id ?? s.model);
	pushRow("Quantisation", (s) => s.modelInfo?.quantisation ?? "—");
	pushRow("Architecture", (s) => s.modelInfo?.architecture ?? "—");
	pushRow("Context", (s) => {
		const ctx = s.modelInfo?.loadedContextLength ?? s.configuredContextTokens;
		return ctx ? String(ctx) : "—";
	});
	pushRow("Warm-up first request (ms, includes model load)", (s) =>
		!s.warmup ? "—" : s.warmup.ok ? fmtNum(s.warmup.ms) : `ERR: ${s.warmup.error ?? "failed"}`
	);
	pushRow("TTFT (ms, med / p90)", (s) =>
		s.ttft.ok ? `${fmtNum(s.ttft.medianMs)} / ${fmtNum(s.ttft.p90Ms)}` : `ERR: ${s.ttft.error ?? "failed"}`
	);
	pushRow("Decode tok/s (med / p90)", (s) => {
		if (!s.decode.ok) return `ERR: ${s.decode.error ?? "failed"}`;
		const tag = s.decode.approx ? " (approx)" : "";
		return `${fmtNum(s.decode.medianTokPerSec)} / ${fmtNum(s.decode.p90TokPerSec)}${tag}`;
	});

	for (const size of prefillSizes) {
		pushRow(`Prefill ${fmtSizeLabel(size)} tok/s (med / p90)`, (s) => {
			const p = s.prefill.find((x) => x.targetTokens === size);
			if (!p) return "—";
			if (p.skipped) return `Skipped (${p.reason ?? "context"})`;
			if (!p.ok) return `ERR: ${p.error ?? "failed"}`;
			const tag = p.approx ? " (approx)" : "";
			return `${fmtNum(p.medianTokPerSec)} / ${fmtNum(p.p90TokPerSec)}${tag}`;
		});
	}

	for (const lvl of concLevels) {
		// Total = all output tokens / wall time (includes queueing and TTFT); per-request = generation speed only.
		pushRow(`Concurrency ${lvl}: total tok/s (wall) / per-request gen tok/s`, (s) => {
			const c = s.concurrency.find((x) => x.level === lvl);
			if (!c) return "—";
			if (!c.ok) return `ERR: ${c.error ?? "failed"}`;
			const tag = c.approx ? " (approx)" : "";
			return `${fmtNum(c.medianTotalTokPerSec)} / ${fmtNum(c.medianPerReqTokPerSec)}${tag}`;
		});
	}

	pushRow("GPU / Hardware", (s) => s.gpu?.summary ?? "—");

	return rows;
}

export function formatReportMd(results) {
	const servers = results.servers;
	const lines = [
		"# Hardware & Serving Performance Report",
		"",
		`Generated: ${results.timestamp} | Repeats: ${results.repeats}`,
		"",
		`| Metric | ${servers.map((s) => s.name).join(" | ")} |`,
		`|---|${servers.map(() => "---:").join("|")}|`,
	];

	for (const row of buildTableRows(results)) {
		const escapedCells = row.cells.map((c) => String(c).replace(/\|/g, "\\|").replace(/\r?\n/g, " "));
		lines.push(`| ${row.label} | ${escapedCells.join(" | ")} |`);
	}

	const notes = [];
	for (const s of servers) {
		if (s.modelInfoNote) notes.push(`- **${s.name}** model info: ${s.modelInfoNote}`);
		if (s.gpu?.note) notes.push(`- **${s.name}** hardware/GPU: ${s.gpu.note}`);
		for (const p of s.prefill) {
			if (p.skipped) notes.push(`- **${s.name}** prefill ${fmtSizeLabel(p.targetTokens)}: ${p.reason}`);
		}
	}
	if (notes.length) {
		lines.push("", "## Notes", "", ...notes);
	}
	lines.push("");
	return lines.join("\n");
}

function renderDecodeBarSvg(servers) {
	const width = 640;
	const barH = 28;
	const gap = 12;
	const padL = 130;
	const padR = 80;
	const padT = 32;
	const padB = 20;
	const height = padT + servers.length * (barH + gap) + padB;
	const values = servers.map((s) => (s.decode.ok ? (s.decode.medianTokPerSec ?? 0) : 0));
	const maxVal = Math.max(1, ...values);
	const plotW = width - padL - padR;

	const bars = servers.map((s, i) => {
		const val = values[i];
		const w = Math.max(2, (val / maxVal) * plotW);
		const y = padT + i * (barH + gap);
		const label = escapeHtml(s.name);
		const text = s.decode.ok ? `${fmtNum(val)} tok/s${s.decode.approx ? " (approx)" : ""}` : "error";
		return [
			`<text x="${padL - 8}" y="${y + barH / 2 + 4}" text-anchor="end" font-size="12" fill="#222">${label}</text>`,
			`<rect x="${padL}" y="${y}" width="${w.toFixed(1)}" height="${barH}" rx="4" fill="#2563eb"/>`,
			`<text x="${(padL + w + 6).toFixed(1)}" y="${y + barH / 2 + 4}" font-size="12" fill="#111">${escapeHtml(text)}</text>`,
		].join("");
	}).join("");

	return `<svg viewBox="0 0 ${width} ${height}" width="100%" style="max-width:${width}px;background:#fafafa;border:1px solid #e5e7eb;border-radius:6px" xmlns="http://www.w3.org/2000/svg">` +
		`<text x="${padL}" y="20" font-size="14" font-weight="600" fill="#111">Decode speed (median tok/s)</text>` +
		bars +
		`</svg>`;
}

function renderPrefillBarSvg(servers) {
	const sizes = [...new Set(servers.flatMap((s) => s.prefill.map((p) => p.targetTokens)))].sort((a, b) => a - b);
	const colors = ["#2563eb", "#16a34a", "#d97706", "#dc2626", "#7c3aed", "#0891b2"];
	const width = 640;
	const padL = 60;
	const padR = 20;
	const padT = 44;
	const padB = 40;
	const plotW = width - padL - padR;
	const plotH = 180;
	const height = padT + plotH + padB;

	const allVals = servers.flatMap((s) => s.prefill.map((p) => (p.ok ? (p.medianTokPerSec ?? 0) : 0)));
	const maxVal = Math.max(1, ...allVals);
	const groupW = plotW / Math.max(1, sizes.length);
	const barW = Math.max(8, Math.min(28, (groupW - 16) / Math.max(1, servers.length)));

	const legend = servers.map((s, si) => {
		const lx = padL + si * 130;
		const color = colors[si % colors.length];
		return `<rect x="${lx}" y="12" width="12" height="12" fill="${color}" rx="2"/>` +
			`<text x="${lx + 16}" y="22" font-size="11" fill="#222">${escapeHtml(s.name)}</text>`;
	}).join("");

	const groups = sizes.map((size, gi) => {
		const gx = padL + gi * groupW;
		const bars = servers.map((s, si) => {
			const p = s.prefill.find((x) => x.targetTokens === size);
			const val = p?.ok ? (p.medianTokPerSec ?? 0) : 0;
			const h = (val / maxVal) * plotH;
			const x = gx + 8 + si * (barW + 2);
			const y = padT + plotH - h;
			const color = colors[si % colors.length];
			return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" fill="${color}" rx="2"/>`;
		}).join("");
		const labelX = gx + groupW / 2;
		return bars + `<text x="${labelX.toFixed(1)}" y="${padT + plotH + 18}" text-anchor="middle" font-size="12" fill="#222">${escapeHtml(fmtSizeLabel(size))}</text>`;
	}).join("");

	return `<svg viewBox="0 0 ${width} ${height}" width="100%" style="max-width:${width}px;background:#fafafa;border:1px solid #e5e7eb;border-radius:6px" xmlns="http://www.w3.org/2000/svg">` +
		`<text x="${padL}" y="38" font-size="13" font-weight="600" fill="#111">Prefill speed vs context (median tok/s, max ${escapeHtml(fmtNum(maxVal, 0))})</text>` +
		legend +
		`<line x1="${padL}" y1="${padT + plotH}" x2="${width - padR}" y2="${padT + plotH}" stroke="#9ca3af"/>` +
		groups +
		`</svg>`;
}

export function formatReportHtml(results) {
	const servers = results.servers;
	const rows = buildTableRows(results);
	const headCells = servers.map((s) => `<th>${escapeHtml(s.name)}</th>`).join("");
	const bodyRows = rows.map((row) => {
		const tds = row.cells.map((c) => `<td>${escapeHtml(c)}</td>`).join("");
		return `<tr><th>${escapeHtml(row.label)}</th>${tds}</tr>`;
	}).join("\n");

	const notes = [];
	for (const s of servers) {
		if (s.modelInfoNote) notes.push(`<li><strong>${escapeHtml(s.name)}</strong> model info: ${escapeHtml(s.modelInfoNote)}</li>`);
		if (s.gpu?.note) notes.push(`<li><strong>${escapeHtml(s.name)}</strong> hardware/GPU: ${escapeHtml(s.gpu.note)}</li>`);
		for (const p of s.prefill) {
			if (p.skipped) notes.push(`<li><strong>${escapeHtml(s.name)}</strong> prefill ${escapeHtml(fmtSizeLabel(p.targetTokens))}: ${escapeHtml(p.reason)}</li>`);
		}
	}

	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Hardware &amp; Serving Performance Report</title>
<style>
body { font-family: system-ui, -apple-system, sans-serif; margin: 24px; color: #111827; line-height: 1.5; }
h1, h2 { margin-top: 24px; }
table { border-collapse: collapse; width: 100%; max-width: 1000px; margin: 16px 0; font-size: 14px; }
th, td { border: 1px solid #d1d5db; padding: 8px 10px; text-align: left; }
thead th { background: #f3f4f6; }
tbody th { background: #f9fafb; font-weight: 600; width: 260px; }
.charts { display: flex; flex-direction: column; gap: 20px; margin: 20px 0; }
</style>
</head>
<body>
<h1>Hardware &amp; Serving Performance Report</h1>
<p>Generated: ${escapeHtml(results.timestamp)} | Repeats: ${escapeHtml(results.repeats)}</p>
<table>
<thead><tr><th>Metric</th>${headCells}</tr></thead>
<tbody>
${bodyRows}
</tbody>
</table>
<div class="charts">
${renderDecodeBarSvg(servers)}
${renderPrefillBarSvg(servers)}
</div>
${notes.length ? `<h2>Notes</h2><ul>${notes.join("")}</ul>` : ""}
</body>
</html>
`;
}
