import { t } from "../i18n.ts";
import { useRef, useState, type MouseEvent, type RefObject } from "react";
import type { CsvPlotData, CsvPlotPoint, CsvPlotSeries } from "../../../src/shared/api.ts";
import {
	getRememberedPlotName,
	rasterizeSvgToPngDataUrl,
	rememberPlotName,
	savePlotPngApi,
} from "./plot-export.ts";
import "./plot.css";

export interface LockedYRange {
	locked: boolean;
	min?: number;
	max?: number;
}

export interface PlotChartProps {
	data: CsvPlotData;
	lockedYRange?: LockedYRange;
	onLockYRangeChange?: (next: LockedYRange) => void;
	folder?: string;
	onOpenFile?: (path: string) => void;
	defaultSaveName?: string;
}

export interface SavePngButtonProps {
	svgRef: RefObject<SVGSVGElement | null>;
	defaultName?: string;
	title?: string;
	subtitle?: string;
	folder?: string;
	onOpenFile?: (path: string) => void;
	className?: string;
}

const SERIES_COLORS = ["var(--acc)", "var(--ok)", "var(--warn)", "var(--bad)", "var(--tintink)"];

const SVG_W = 640;
const SVG_H = 300;
const PAD_L = 62;
const PAD_R = 20;
const PAD_T = 26;
const PAD_B = 42;

function fmtCoord(n: number): string {
	return String(Number(n.toFixed(2)));
}

export function formatAxisTick(value: number): string {
	if (!Number.isFinite(value)) return "0";
	if (Math.abs(value) < 1e-12) return "0";
	const abs = Math.abs(value);
	if (abs >= 1e5 || abs < 1e-3) return value.toExponential(2);
	if (Number.isInteger(value)) return String(value);
	return String(Number(value.toPrecision(4)));
}

export function computeYBounds(
	points: readonly CsvPlotPoint[],
	lock?: LockedYRange,
	dataMin?: number,
	dataMax?: number,
): { min: number; max: number } {
	let rawMin = Infinity;
	let rawMax = -Infinity;
	for (const p of points) {
		if (!Number.isFinite(p.y)) continue;
		if (p.y < rawMin) rawMin = p.y;
		if (p.y > rawMax) rawMax = p.y;
	}
	if (!Number.isFinite(rawMin) || !Number.isFinite(rawMax)) {
		rawMin = 0;
		rawMax = 1;
	}

	let min = lock?.locked && lock.min !== undefined && Number.isFinite(lock.min)
		? lock.min
		: dataMin !== undefined && Number.isFinite(dataMin)
			? dataMin
			: rawMin;
	let max = lock?.locked && lock.max !== undefined && Number.isFinite(lock.max)
		? lock.max
		: dataMax !== undefined && Number.isFinite(dataMax)
			? dataMax
			: rawMax;

	if (min > max) {
		const tmp = min;
		min = max;
		max = tmp;
	}
	if (min === max) {
		const pad = min === 0 ? 1 : Math.abs(min) >= 1 ? Math.max(1, Math.abs(min) * 0.1) : Math.abs(min) * 0.2;
		return { min: min - pad, max: max + pad };
	}
	return { min, max };
}

export function computeXBounds(points: readonly CsvPlotPoint[]): { min: number; max: number } {
	let min = Infinity;
	let max = -Infinity;
	for (const p of points) {
		if (!Number.isFinite(p.x)) continue;
		if (p.x < min) min = p.x;
		if (p.x > max) max = p.x;
	}
	if (!Number.isFinite(min) || !Number.isFinite(max)) return { min: 0, max: 1 };
	if (min === max) {
		const pad = min === 0 ? 1 : Math.max(1, Math.abs(min) * 0.1);
		return { min: min - pad, max: max + pad };
	}
	return { min, max };
}

export function computeNiceTicks(min: number, max: number, count = 5): number[] {
	if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return [min];
	const span = max - min;
	const roughStep = span / Math.max(1, count - 1);
	const mag = 10 ** Math.floor(Math.log10(roughStep));
	const norm = roughStep / mag;
	const niceNorm = norm <= 1.5 ? 1 : norm <= 3 ? 2 : norm <= 7 ? 5 : 10;
	const step = niceNorm * mag;
	const start = Math.ceil(min / step) * step;
	const ticks: number[] = [];
	for (let v = start; v <= max + step * 1e-9; v += step) {
		ticks.push(Math.abs(v) < step * 1e-9 ? 0 : Number(v.toPrecision(10)));
	}
	if (ticks.length < 2) return [min, (min + max) / 2, max];
	return ticks;
}

export function buildStepPath(coords: readonly { x: number; y: number }[]): string {
	const first = coords[0];
	if (!first) return "";
	const parts = [`M ${fmtCoord(first.x)} ${fmtCoord(first.y)}`];
	for (let i = 1; i < coords.length; i++) {
		const pt = coords[i]!;
		parts.push(`H ${fmtCoord(pt.x)} V ${fmtCoord(pt.y)}`);
	}
	return parts.join(" ");
}

function suggestPlotName(raw?: string): string {
	const cleaned = (raw ?? "plot")
		.trim()
		.toLowerCase()
		.replace(/\s+/g, "-")
		.replace(/[^a-z0-9._-]/g, "");
	return cleaned || "plot";
}

function parseOptionalNumber(raw: string): number | undefined {
	const trimmed = raw.trim();
	if (!trimmed) return undefined;
	const num = Number(trimmed);
	return Number.isFinite(num) ? num : undefined;
}

/**
 * Reusable Save as PNG control for SVG charts and waveform views.
 * Asks for a plot name on first save, reuses the remembered session name afterwards,
 * and prompts Overwrite or Rename on 409 conflicts.
 */
export function SavePngButton({
	svgRef,
	defaultName,
	title,
	subtitle,
	folder,
	onOpenFile,
	className,
}: SavePngButtonProps) {
	const [mode, setMode] = useState<"idle" | "naming" | "conflict">("idle");
	const [nameInput, setNameInput] = useState(() => suggestPlotName(defaultName ?? title));
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [savedPath, setSavedPath] = useState<string | null>(null);
	const [conflict, setConflict] = useState<{ name: string; path: string; error: string } | null>(null);

	async function performSave(rawName: string, overwrite: boolean): Promise<void> {
		if (!folder) {
			setError("Open a project folder before saving.");
			return;
		}
		const svg = svgRef.current;
		if (!svg) {
			setError("Plot SVG is not ready yet.");
			return;
		}
		const chosen = rawName.trim();
		if (!chosen) {
			setError("Enter a plot name.");
			return;
		}
		setBusy(true);
		setError(null);
		try {
			const dataUrl = await rasterizeSvgToPngDataUrl(svg, title, subtitle);
			const res = await savePlotPngApi({
				folder,
				name: chosen,
				data: dataUrl,
				overwrite,
			});
			rememberPlotName(chosen);
			if (res.ok) {
				setSavedPath(res.path);
				setConflict(null);
				setMode("idle");
			} else if (res.exists) {
				setConflict({ name: chosen, path: res.path, error: res.error });
				setMode("conflict");
			}
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	}

	function handleStart(): void {
		setError(null);
		const remembered = getRememberedPlotName();
		if (remembered) {
			void performSave(remembered, false);
			return;
		}
		setNameInput(suggestPlotName(defaultName ?? title));
		setMode("naming");
	}

	return (
		<div className={className ? `plot-save-wrap ${className}` : "plot-save-wrap"}>
			{mode === "idle" && (
				<button
					type="button"
					className="btn small"
					disabled={!folder || busy}
					title={!folder ? "Open a project folder to save PNG" : undefined}
					onClick={handleStart}
				>
					{busy ? "Saving…" : "Save as PNG"}
				</button>
			)}

			{mode === "naming" && (
				<form
					className="plot-save-form"
					onSubmit={(e) => {
						e.preventDefault();
						void performSave(nameInput, false);
					}}
				>
					<input
						className="input mono plot-save-name"
						aria-label="Plot PNG name"
						placeholder="plot-name"
						value={nameInput}
						disabled={busy}
						onChange={(e) => setNameInput(e.target.value)}
					/>
					<button type="submit" className="btn btn-primary small" disabled={busy || !nameInput.trim()}>
						{busy ? "Saving…" : t("Save")}
					</button>
					<button
						type="button"
						className="btn btn-ghost small"
						disabled={busy}
						onClick={() => {
							setMode("idle");
							setError(null);
						}}
					>
						{t("Cancel")}
					</button>
				</form>
			)}

			{mode === "conflict" && conflict && (
				<div className="plot-save-conflict" role="alert">
					<span className="small tone-warn">{conflict.path} exists</span>
					<button
						type="button"
						className="btn btn-danger small"
						disabled={busy}
						onClick={() => void performSave(conflict.name, true)}
					>
						{t("Overwrite")}
					</button>
					<button
						type="button"
						className="btn small"
						disabled={busy}
						onClick={() => {
							setNameInput(conflict.name);
							setConflict(null);
							setMode("naming");
						}}
					>
						{t("Rename")}
					</button>
					<button
						type="button"
						className="btn btn-ghost small"
						disabled={busy}
						onClick={() => {
							setConflict(null);
							setMode("idle");
						}}
					>
						{t("Cancel")}
					</button>
				</div>
			)}

			{savedPath && (
				onOpenFile
					? <button type="button" className="btn btn-ghost small mono tone-ok" onClick={() => onOpenFile(savedPath)}>{savedPath}</button>
					: <span className="small mono tone-ok">{savedPath}</span>
			)}

			{error && <span className="small tone-bad" role="alert">{error}</span>}
		</div>
	);
}

function seriesLabel(s: CsvPlotSeries): string {
	const parts = [s.name];
	if (s.qFormat) parts.push(s.qFormat);
	if (s.isGolden) parts.push("golden");
	return parts.join(" · ");
}

/**
 * Shared interactive SVG plot renderer for CSV plot steps and inline plot cards.
 * Supports line, step, and scatter plots, golden dashed series, grid toggle,
 * shared or local Y-axis locking, and light-report PNG export.
 */
export function PlotChart({
	data,
	lockedYRange,
	onLockYRangeChange,
	folder,
	onOpenFile,
	defaultSaveName,
}: PlotChartProps) {
	const svgRef = useRef<SVGSVGElement | null>(null);
	const [showGrid, setShowGrid] = useState<boolean>(data.grid ?? true);
	const [localLock, setLocalLock] = useState<LockedYRange>({ locked: false });
	const [hover, setHover] = useState<{ series: string; x: number; y: number } | null>(null);

	const effectiveLock = lockedYRange ?? localLock;
	const allPoints = data.series.flatMap(s => s.points);
	const hasPoints = allPoints.length > 0;

	const autoBounds = computeYBounds(allPoints, undefined, data.yMin, data.yMax);
	const yBounds = computeYBounds(allPoints, effectiveLock, data.yMin, data.yMax);
	const xBounds = computeXBounds(allPoints);

	const plotW = SVG_W - PAD_L - PAD_R;
	const plotH = SVG_H - PAD_T - PAD_B;
	const xOf = (x: number) => PAD_L + ((x - xBounds.min) / (xBounds.max - xBounds.min)) * plotW;
	const yOf = (y: number) => {
		const clamped = Math.max(yBounds.min, Math.min(yBounds.max, y));
		return PAD_T + plotH - ((clamped - yBounds.min) / (yBounds.max - yBounds.min)) * plotH;
	};

	const xTicks = computeNiceTicks(xBounds.min, xBounds.max, 5);
	const yTicks = computeNiceTicks(yBounds.min, yBounds.max, 5);

	function updateLock(next: LockedYRange): void {
		if (!lockedYRange) setLocalLock(next);
		onLockYRangeChange?.(next);
	}

	function handleLockToggle(checked: boolean): void {
		if (checked) {
			updateLock({
				locked: true,
				min: effectiveLock.min ?? Number(autoBounds.min.toPrecision(4)),
				max: effectiveLock.max ?? Number(autoBounds.max.toPrecision(4)),
			});
		} else {
			updateLock({
				locked: false,
				min: effectiveLock.min,
				max: effectiveLock.max,
			});
		}
	}

	function handleMinChange(raw: string): void {
		const min = parseOptionalNumber(raw);
		updateLock({ locked: true, min, max: effectiveLock.max });
	}

	function handleMaxChange(raw: string): void {
		const max = parseOptionalNumber(raw);
		updateLock({ locked: true, min: effectiveLock.min, max });
	}

	function handleSvgMouseMove(e: MouseEvent<SVGSVGElement>): void {
		if (!hasPoints) return;
		const rect = e.currentTarget.getBoundingClientRect();
		if (rect.width <= 0 || rect.height <= 0) return;
		const svgX = ((e.clientX - rect.left) / rect.width) * SVG_W;
		const svgY = ((e.clientY - rect.top) / rect.height) * SVG_H;

		let best: { series: string; x: number; y: number; dist: number } | null = null;
		for (const s of data.series) {
			for (const p of s.points) {
				if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
				const dx = xOf(p.x) - svgX;
				const dy = yOf(p.y) - svgY;
				const dist = dx * dx + dy * dy;
				if (dist <= 400 && (!best || dist < best.dist)) {
					best = { series: s.name, x: p.x, y: p.y, dist };
				}
			}
		}
		setHover(best ? { series: best.series, x: best.x, y: best.y } : null);
	}

	const minInputVal = effectiveLock.min !== undefined ? String(effectiveLock.min) : "";
	const maxInputVal = effectiveLock.max !== undefined ? String(effectiveLock.max) : "";

	return (
		<div className="plot-card">
			<div className="plot-header">
				<div className="plot-title-group">
					<span className="plot-title">{data.title || "Plot"}</span>
					<span className="small muted mono">{data.plotType} · {data.rowCount} rows</span>
				</div>
				<div className="plot-controls">
					<label className="check plot-check">
						<input
							type="checkbox"
							checked={showGrid}
							onChange={(e) => setShowGrid(e.target.checked)}
						/>
						Grid
					</label>
					<label className="check plot-check">
						<input
							type="checkbox"
							checked={effectiveLock.locked}
							onChange={(e) => handleLockToggle(e.target.checked)}
						/>
						Lock Y axis
					</label>
					<span className="plot-y-bounds">
						<input
							type="number"
							step="any"
							className="input mono plot-y-input"
							aria-label="Y min"
							placeholder="min"
							value={minInputVal}
							onChange={(e) => handleMinChange(e.target.value)}
						/>
						<span className="muted">–</span>
						<input
							type="number"
							step="any"
							className="input mono plot-y-input"
							aria-label="Y max"
							placeholder="max"
							value={maxInputVal}
							onChange={(e) => handleMaxChange(e.target.value)}
						/>
					</span>
					<SavePngButton
						svgRef={svgRef}
						defaultName={defaultSaveName ?? data.title}
						title={data.title}
						folder={folder}
						onOpenFile={onOpenFile}
					/>
				</div>
			</div>

			<div className="plot-svg-wrap">
				<svg
					ref={svgRef}
					className="plot-svg"
					viewBox={`0 0 ${SVG_W} ${SVG_H}`}
					role="img"
					aria-label={data.title || "CSV plot"}
					onMouseMove={handleSvgMouseMove}
					onMouseLeave={() => setHover(null)}
				>
					{/* Inline legend in SVG so exported PNGs retain series keys and golden dashes. */}
					{data.series.length > 0 && (
						<g>
							{data.series.slice(0, 5).map((s, si) => {
								const color = SERIES_COLORS[si % SERIES_COLORS.length]!;
								const lx = PAD_L + si * 114;
								return (
									<g key={s.name}>
										<line
											x1={lx}
											y1={12}
											x2={lx + 16}
											y2={12}
											stroke={color}
											strokeWidth="2"
											strokeDasharray={s.isGolden ? "6 3" : undefined}
										/>
										<text x={lx + 20} y={15} fontSize="10" fill="var(--ink)">
											{seriesLabel(s).slice(0, 16)}
										</text>
									</g>
								);
							})}
						</g>
					)}

					{yTicks.map((val, idx) => {
						const y = yOf(val);
						return (
							<g key={`y-${idx}`}>
								{showGrid && (
									<line
										data-plot-grid="true"
										x1={PAD_L}
										y1={y}
										x2={SVG_W - PAD_R}
										y2={y}
										stroke="var(--line)"
										strokeWidth="1"
									/>
								)}
								<text x={PAD_L - 6} y={y + 3} textAnchor="end" fontSize="10" fill="var(--muted)">
									{formatAxisTick(val)}
								</text>
							</g>
						);
					})}

					{xTicks.map((val, idx) => {
						const x = xOf(val);
						return (
							<g key={`x-${idx}`}>
								{showGrid && (
									<line
										data-plot-grid="true"
										x1={x}
										y1={PAD_T}
										x2={x}
										y2={PAD_T + plotH}
										stroke="var(--line)"
										strokeWidth="1"
									/>
								)}
								<text x={x} y={PAD_T + plotH + 14} textAnchor="middle" fontSize="10" fill="var(--muted)">
									{formatAxisTick(val)}
								</text>
							</g>
						);
					})}

					<line x1={PAD_L} y1={PAD_T} x2={PAD_L} y2={PAD_T + plotH} stroke="var(--line2)" strokeWidth="1" />
					<line x1={PAD_L} y1={PAD_T + plotH} x2={SVG_W - PAD_R} y2={PAD_T + plotH} stroke="var(--line2)" strokeWidth="1" />

					{data.xLabel && (
						<text x={PAD_L + plotW / 2} y={SVG_H - 6} textAnchor="middle" fontSize="10" fill="var(--muted)">
							{data.xLabel}
						</text>
					)}
					{data.yLabel && (
						<text
							x={14}
							y={PAD_T + plotH / 2}
							textAnchor="middle"
							fontSize="10"
							fill="var(--muted)"
							transform={`rotate(-90 14 ${PAD_T + plotH / 2})`}
						>
							{data.yLabel}
						</text>
					)}

					{!hasPoints && (
						<text x={PAD_L + plotW / 2} y={PAD_T + plotH / 2} textAnchor="middle" fontSize="12" fill="var(--muted)">
							No data points
						</text>
					)}

					{data.series.map((s, si) => {
						const color = SERIES_COLORS[si % SERIES_COLORS.length]!;
						const validPts = s.points.filter(p => Number.isFinite(p.x) && Number.isFinite(p.y));
						const coords = validPts.map(p => ({ x: xOf(p.x), y: yOf(p.y), raw: p }));
						const dash = s.isGolden ? "6 3" : undefined;

						return (
							<g key={s.name} data-golden={s.isGolden ? "true" : undefined}>
								{data.plotType === "line" && coords.length > 1 && (
									<polyline
										fill="none"
										stroke={color}
										strokeWidth="2"
										strokeDasharray={dash}
										points={coords.map(c => `${fmtCoord(c.x)},${fmtCoord(c.y)}`).join(" ")}
									/>
								)}
								{data.plotType === "step" && coords.length > 0 && (
									<path
										fill="none"
										stroke={color}
										strokeWidth="2"
										strokeDasharray={dash}
										d={buildStepPath(coords)}
									/>
								)}
								{(data.plotType === "scatter" || coords.length <= 80) && coords.map((c, pi) => (
									<circle
										key={pi}
										cx={c.x}
										cy={c.y}
										r={data.plotType === "scatter" ? 3.5 : 2.5}
										fill={s.isGolden && data.plotType === "scatter" ? "var(--bg)" : color}
										stroke={s.isGolden ? color : undefined}
										strokeWidth={s.isGolden ? 1.5 : undefined}
										strokeDasharray={s.isGolden && data.plotType === "scatter" ? "3 2" : undefined}
									>
										<title>{`${s.name}: (${formatAxisTick(c.raw.x)}, ${formatAxisTick(c.raw.y)})`}</title>
									</circle>
								))}
							</g>
						);
					})}
				</svg>
			</div>

			<div className="plot-footer small muted">
				<span className="plot-legend">
					{data.series.map((s, si) => {
						const color = SERIES_COLORS[si % SERIES_COLORS.length]!;
						return (
							<span key={s.name} className="plot-legend-item">
								<span
									className={s.isGolden ? "plot-swatch plot-swatch-dashed" : "plot-swatch"}
									style={{ borderTopColor: color }}
								/>
								<span>{seriesLabel(s)}</span>
							</span>
						);
					})}
				</span>
				{hover && (
					<span className="mono">
						{hover.series}: ({formatAxisTick(hover.x)}, {formatAxisTick(hover.y)})
					</span>
				)}
			</div>
		</div>
	);
}
