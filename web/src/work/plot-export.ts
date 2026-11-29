export interface ResolveSvgOptions {
	title?: string;
	subtitle?: string;
	width?: number;
	height?: number;
	scale?: number;
}

export interface SavePlotPngRequest {
	folder: string;
	name: string;
	data: string;
	overwrite?: boolean;
}

export type SavePlotPngResponse =
	| { ok: true; path: string }
	| { ok: false; exists: true; path: string; error: string };

const LIGHT_REPORT_VARS: Record<string, string> = {
	"--bg": "#ffffff",
	"--panel": "#ffffff",
	"--card": "#ffffff",
	"--text": "#111827",
	"--ink": "#111827",
	"--ink2": "#374151",
	"--muted": "#4b5563",
	"--border": "#d1d5db",
	"--line": "#d1d5db",
	"--line2": "#9ca3af",
	"--dash": "#6b7280",
	"--accent": "#2563eb",
	"--acc": "#2563eb",
	"--onacc": "#ffffff",
	"--tint": "#dbeafe",
	"--tintink": "#1d4ed8",
	"--ok": "#0f766e",
	"--okb": "#ccfbf1",
	"--warn": "#b45309",
	"--warnb": "#fef3c7",
	"--bad": "#dc2626",
	"--badink": "#991b1b",
	"--badb": "#fee2e2",
	"--pill": "#f3f4f6",
	"--addink": "#0f766e",
	"--ring": "#2563eb",
	"--sans": "Inter, ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif",
	"--mono": "'JetBrains Mono', ui-monospace, SFMono-Regular, Consolas, 'Liberation Mono', monospace",
};

let rememberedPlotName: string | null = null;

/** Saves the plot name in memory for reuse during the current browser session. */
export function rememberPlotName(name: string): string {
	const trimmed = name.trim();
	rememberedPlotName = trimmed || null;
	return rememberedPlotName ?? "";
}

/** Returns the last saved plot name in this browser session, if any. */
export function getRememberedPlotName(): string | null {
	return rememberedPlotName;
}

/** Clears the remembered session plot name. */
export function clearRememberedPlotName(): void {
	rememberedPlotName = null;
}

function escapeXml(text: string): string {
	return text
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&apos;");
}

function replaceCssVars(markup: string): string {
	let out = markup;
	// Resolve innermost var(...) first so nested fallbacks simplify cleanly.
	for (let i = 0; i < 5; i++) {
		const next = out.replace(/var\(\s*(--[a-zA-Z0-9_-]+)\s*(?:,\s*([^()]+?))?\s*\)/g, (_m, name: string, fallback?: string) => {
			return LIGHT_REPORT_VARS[name] ?? (fallback ? fallback.trim() : "#111827");
		});
		if (next === out) break;
		out = next;
	}
	return out.replace(/var\(\s*(--[a-zA-Z0-9_-]+)\s*(?:,\s*([^)]+?))?\s*\)/g, (_m, name: string, fallback?: string) => {
		return LIGHT_REPORT_VARS[name] ?? (fallback ? fallback.trim() : "#111827");
	});
}

function parseNumericAttr(attrs: string, name: string): number | undefined {
	const match = attrs.match(new RegExp(`\\b${name}\\s*=\\s*"([^"]+)"`, "i"))
		?? attrs.match(new RegExp(`\\b${name}\\s*=\\s*'([^']+)'`, "i"));
	if (!match?.[1]) return undefined;
	const raw = match[1].trim();
	if (raw.endsWith("%")) return undefined;
	const n = Number.parseFloat(raw);
	return Number.isFinite(n) && n > 0 ? n : undefined;
}

function parseViewBox(attrs: string): { minX: number; minY: number; width: number; height: number } | undefined {
	const match = attrs.match(/\bviewBox\s*=\s*"([^"]+)"/i) ?? attrs.match(/\bviewBox\s*=\s*'([^']+)'/i);
	if (!match?.[1]) return undefined;
	const parts = match[1].trim().split(/[\s,]+/).map(Number);
	if (parts.length !== 4 || parts.some(n => !Number.isFinite(n))) return undefined;
	const [minX, minY, width, height] = parts as [number, number, number, number];
	if (width <= 0 || height <= 0) return undefined;
	return { minX, minY, width, height };
}

function upsertAttr(attrs: string, name: string, value: string): string {
	const dq = new RegExp(`\\b${name}\\s*=\\s*"[^"]*"`, "i");
	const sq = new RegExp(`\\b${name}\\s*=\\s*'[^']*'`, "i");
	const formatted = `${name}="${value}"`;
	if (dq.test(attrs)) return attrs.replace(dq, formatted);
	if (sq.test(attrs)) return attrs.replace(sq, formatted);
	return `${attrs} ${formatted}`;
}

/**
 * Rewrites SVG markup into a standalone light-report SVG: replaces all CSS custom
 * properties with high-contrast light colors, injects an explicit white background,
 * optionally prepends a title/subtitle header, and scales dimensions to at least 2x.
 */
export function resolveSvgForLightReport(svgMarkup: string, options?: ResolveSvgOptions): string {
	const openMatch = svgMarkup.match(/<svg\b([^>]*)>/i);
	if (!openMatch) return replaceCssVars(svgMarkup);

	const fullOpen = openMatch[0];
	const openStart = openMatch.index ?? 0;
	const openEnd = openStart + fullOpen.length;
	const closeIdx = svgMarkup.toLowerCase().lastIndexOf("</svg>");
	const innerRaw = closeIdx >= openEnd ? svgMarkup.slice(openEnd, closeIdx) : svgMarkup.slice(openEnd);

	let attrs = openMatch[1] ?? "";
	const vb = parseViewBox(attrs);
	const attrW = parseNumericAttr(attrs, "width");
	const attrH = parseNumericAttr(attrs, "height");
	const baseW = options?.width ?? attrW ?? vb?.width ?? 800;
	const baseH = options?.height ?? attrH ?? vb?.height ?? 450;
	const scale = Math.max(2, options?.scale ?? 2);

	const title = options?.title?.trim() ?? "";
	const subtitle = options?.subtitle?.trim() ?? "";
	const headerH = (title ? 24 : 0) + (subtitle ? 18 : 0) + (title || subtitle ? 12 : 0);

	const vbX = vb?.minX ?? 0;
	const vbY = vb?.minY ?? 0;
	const vbW = vb?.width ?? baseW;
	const vbH = vb?.height ?? baseH;

	let body = innerRaw;
	if (headerH > 0) {
		const headerParts: string[] = [];
		if (title) {
			headerParts.push(`<text x="14" y="24" font-size="15" font-weight="600" fill="#111827">${escapeXml(title)}</text>`);
		}
		if (subtitle) {
			const subY = title ? 42 : 22;
			headerParts.push(`<text x="14" y="${subY}" font-size="12" fill="#4b5563">${escapeXml(subtitle)}</text>`);
		}
		const tx = -vbX;
		const ty = -vbY + headerH;
		body = `${headerParts.join("")}<g transform="translate(${tx}, ${ty})">${innerRaw}</g>`;
		attrs = upsertAttr(attrs, "viewBox", `0 0 ${vbW} ${vbH + headerH}`);
	} else if (!vb) {
		attrs = upsertAttr(attrs, "viewBox", `0 0 ${baseW} ${baseH}`);
	}

	const totalBaseH = baseH + (vb ? (headerH * baseH) / vbH : headerH);
	const outW = Math.max(2, Math.round(baseW * scale));
	const outH = Math.max(2, Math.round(totalBaseH * scale));

	if (!/\bxmlns\s*=/i.test(attrs)) {
		attrs = `${attrs} xmlns="http://www.w3.org/2000/svg"`;
	}
	if (!/\bcolor\s*=/i.test(attrs)) {
		attrs = `${attrs} color="#111827"`;
	}
	attrs = upsertAttr(attrs, "width", String(outW));
	attrs = upsertAttr(attrs, "height", String(outH));

	const waveStyle = /\bwave-(grid|value|unknown|cursor)\b/.test(body)
		? '<style>text{fill:#111827;font:12px var(--mono)}.wave-grid{stroke:#d1d5db;opacity:1}.wave-value{color:#0f766e}.wave-unknown{color:#dc2626}.wave-value path,.wave-value rect,.wave-unknown rect{stroke:currentColor;fill:none}.wave-cursor{stroke:#b45309;stroke-dasharray:4 2}</style>'
		: "";
	const bgRect = '<rect width="100%" height="100%" fill="#ffffff"/>';
	const assembled = `<svg${attrs}>${waveStyle}${bgRect}${body}</svg>`;
	return replaceCssVars(assembled);
}

/** Sends a rasterized PNG data URL to the server to save under `<folder>/plots/<name>.png`. */
export async function savePlotPngApi(request: SavePlotPngRequest): Promise<SavePlotPngResponse> {
	const response = await fetch("/api/plots/png", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(request),
	});
	const data = (await response.json().catch(() => ({}))) as Partial<SavePlotPngResponse> & { error?: string };
	if (response.status === 409) {
		return {
			ok: false,
			exists: true,
			path: data.path ?? `plots/${request.name}.png`,
			error: data.error ?? `plots/${request.name}.png already exists.`,
		};
	}
	if (!response.ok) {
		throw new Error(data.error ?? `The server answered ${response.status}.`);
	}
	return { ok: true, path: data.path ?? `plots/${request.name}.png` };
}

function loadImage(src: string): Promise<HTMLImageElement> {
	return new Promise((resolve, reject) => {
		const img = new Image();
		img.onload = () => resolve(img);
		img.onerror = () => reject(new Error("Could not decode SVG for PNG export."));
		img.src = src;
	});
}

/**
 * Resolves an SVG DOM element into a light-report SVG, renders it to an offscreen
 * canvas at 2x+ CSS pixel resolution on a white background, and returns a PNG data URL.
 */
export async function rasterizeSvgToPngDataUrl(
	svgElement: SVGSVGElement,
	title?: string,
	subtitle?: string,
): Promise<string> {
	const rect = svgElement.getBoundingClientRect();
	const vb = svgElement.viewBox?.baseVal;
	const attrW = Number.parseFloat(svgElement.getAttribute("width") ?? "");
	const attrH = Number.parseFloat(svgElement.getAttribute("height") ?? "");

	const cssWidth = rect.width > 0 ? rect.width : vb && vb.width > 0 ? vb.width : Number.isFinite(attrW) && attrW > 0 ? attrW : 800;
	const cssHeight = rect.height > 0 ? rect.height : vb && vb.height > 0 ? vb.height : Number.isFinite(attrH) && attrH > 0 ? attrH : 450;

	const rawSvg = typeof XMLSerializer !== "undefined"
		? new XMLSerializer().serializeToString(svgElement)
		: svgElement.outerHTML;

	const lightSvg = resolveSvgForLightReport(rawSvg, {
		title,
		subtitle,
		width: cssWidth,
		height: cssHeight,
		scale: 2,
	});

	const outW = parseNumericAttr(lightSvg, "width") ?? Math.round(cssWidth * 2);
	const outH = parseNumericAttr(lightSvg, "height") ?? Math.round(cssHeight * 2);

	const canBlobUrl = typeof URL !== "undefined"
		&& typeof URL.createObjectURL === "function"
		&& typeof URL.revokeObjectURL === "function"
		&& typeof Blob !== "undefined";

	const objectUrl = canBlobUrl
		? URL.createObjectURL(new Blob([lightSvg], { type: "image/svg+xml;charset=utf-8" }))
		: null;
	const src = objectUrl ?? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(lightSvg)}`;

	try {
		const img = await loadImage(src);
		const canvas = document.createElement("canvas");
		canvas.width = Math.max(Math.round(cssWidth * 2), Math.round(outW));
		canvas.height = Math.max(Math.round(cssHeight * 2), Math.round(outH));
		const ctx = canvas.getContext("2d");
		if (!ctx) throw new Error("Could not create 2D canvas context.");
		ctx.fillStyle = "#ffffff";
		ctx.fillRect(0, 0, canvas.width, canvas.height);
		ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
		return canvas.toDataURL("image/png");
	} finally {
		if (objectUrl) URL.revokeObjectURL(objectUrl);
	}
}
