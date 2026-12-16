import { t } from "../i18n.ts";
// Interactive SVG waveform viewer for the Work screen's Wave tab; fetches paged VCD changes from /api/wave.
import { useEffect, useMemo, useState, type MouseEvent, type WheelEvent } from "react";
import { boxes, timeX, type Sample } from "./wave-layout.ts";
import { defaultRadix, formatWaveValue, radixChoices, valueAt, type Radix } from "./wave-radix.ts";
import "./wave.css";

interface Signal {
	id: string;
	name: string;
	width: number;
}

interface Page {
	signals: Signal[];
	duration: number;
	timescale: string;
	truncated: boolean;
	changes: { id: string; time: number; value: string }[];
	initial: Record<string, string>;
}

interface TimeRange {
	from: number;
	to: number;
}

const SVG_WIDTH = 800;
const ROW_HEIGHT = 50;
const TOP_MARGIN = 38;

async function fetchWavePage(
	folder: string,
	path: string,
	signal: AbortSignal,
	params: Record<string, string> = {},
): Promise<Page> {
	const response = await fetch("/api/wave?" + new URLSearchParams({ folder, path, ...params }), { signal });
	const data = await response.json();
	if (!response.ok) throw Error(data.error);
	return data;
}

function clampViewport(center: number, span: number, duration: number): TimeRange {
	const width = Math.min(duration, Math.max(1, span));
	const from = Math.max(0, Math.min(duration - width, center - width / 2));
	return { from, to: from + width };
}

function buildSignalSeries(page: Page | undefined, from: number): Map<string, Sample[]> {
	const map = new Map<string, Sample[]>();
	if (!page) return map;
	for (const signal of page.signals) {
		map.set(signal.id, [{ time: from, value: page.initial[signal.id] ?? "x" }]);
	}
	for (const change of page.changes) {
		map.get(change.id)?.push(change);
	}
	return map;
}

function SignalSidebar({
	signals,
	selected,
	search,
	onSearch,
	onToggle,
}: {
	signals: Signal[];
	selected: string[];
	search: string;
	onSearch: (value: string) => void;
	onToggle: (name: string, checked: boolean) => void;
}) {
	const query = search.toLowerCase();
	const filtered = signals.filter(signal => signal.name.toLowerCase().includes(query));
	return (
		<aside data-contextual-target="rtl-wave-signals">
			<input
				className="input"
				aria-label={t("Search signals")}
				placeholder={t("Search signals")}
				value={search}
				onChange={event => onSearch(event.target.value)}
			/>
			{filtered.map(signal => (
				<label key={signal.name}>
					<input
						type="checkbox"
						checked={selected.includes(signal.name)}
						onChange={event => onToggle(signal.name, event.target.checked)}
					/>
					{signal.name}
				</label>
			))}
		</aside>
	);
}

function WaveToolbar({
	range,
	duration,
	cursor,
	onMove,
}: {
	range: TimeRange;
	duration: number;
	cursor: number | undefined;
	onMove: (center: number, span: number) => void;
}) {
	const span = range.to - range.from;
	const center = range.from + span / 2;
	const actions: [string, number, number][] = [
		["Pan left", -1, 1],
		["Zoom in", 0, 0.5],
		["Zoom out", 0, 2],
		["Pan right", 1, 1],
	];

	return (
		<div className="work-actions">
			{actions.map(([label, panDir, zoomFactor]) => (
				<button
					type="button"
					key={label}
					className="btn small"
					onClick={() => onMove(center + (panDir * span) / 3, Math.min(duration, span * zoomFactor))}
				>
					{label}
				</button>
			))}
			{cursor !== undefined && <output>{t("Cursor")} {cursor}</output>}
		</div>
	);
}

function WaveSvg({
	activeSignals,
	series,
	range,
	lastTime,
	cursor,
	onMove,
	onSelectCursor,
	show,
}: {
	activeSignals: Signal[];
	series: Map<string, Sample[]>;
	range: TimeRange;
	lastTime: number;
	cursor: number | undefined;
	onMove: (center: number, span: number) => void;
	onSelectCursor: (time: number) => void;
	/** Formats a value in the signal's chosen radix. */
	show: (signal: Signal, bits: string) => string;
}) {
	const span = range.to - range.from;
	const center = range.from + span / 2;
	const height = TOP_MARGIN + activeSignals.length * ROW_HEIGHT;
	const toX = (time: number) => timeX(time, range.from, range.to, SVG_WIDTH);

	function handleWheel(event: WheelEvent<SVGSVGElement>): void {
		const rect = event.currentTarget.getBoundingClientRect();
		const anchor = range.from + (span * (event.clientX - rect.left)) / rect.width;
		if (event.shiftKey || event.deltaX) {
			onMove(center + (Math.sign(event.deltaX || event.deltaY) * span) / 5, span);
		} else {
			const factor = event.deltaY > 0 ? 1.4 : 1 / 1.4;
			onMove(anchor + (center - anchor) * factor, span * factor);
		}
	}

	function handleClick(event: MouseEvent<SVGSVGElement>): void {
		const rect = event.currentTarget.getBoundingClientRect();
		onSelectCursor(Math.round(range.from + (span * (event.clientX - rect.left)) / rect.width));
	}

	return (
		<svg role="img" aria-label={t("Signal waveforms")} viewBox={`0 0 ${SVG_WIDTH} ${height}`} data-contextual-target="rtl-wave-cursor" onWheel={handleWheel} onClick={handleClick}>
			{Array.from({ length: 6 }, (_, index) => (
				<g key={index}>
					<line x1={160 * index} x2={160 * index} y1={20} y2={height} className="wave-grid" />
					<text x={160 * index} y={15} textAnchor={index === 5 ? "end" : "start"}>
						{Number((range.from + (span * index) / 5).toPrecision(6))}
					</text>
				</g>
			))}
			{activeSignals.map((signal, rowIndex) => {
				const y = TOP_MARGIN + rowIndex * ROW_HEIGHT;
				const samples = series.get(signal.id) ?? [];
				const cursorSample = cursor === undefined || cursor > lastTime
					? undefined
					: samples.reduce<Sample | undefined>((found, sample) => (sample.time <= cursor ? sample : found), undefined);

				return (
					<g key={signal.name}>
						<text x={2} y={y}>
							{signal.name}
							{cursorSample ? " = " + show(signal, cursorSample.value) : ""}
						</text>
						{boxes(samples, range.from, lastTime).map((box, boxIndex) => {
							const x1 = toX(box.start);
							const x2 = toX(box.end);
							const isUnknown = /[xz]/i.test(box.value.replace(/^0x/, ""));
							const top = y + 5;
							const bottom = y + 23;
							return (
								<g key={boxIndex} className={isUnknown ? "wave-unknown" : "wave-value"}>
									{signal.width === 1 && !isUnknown ? (
										<path d={`M${x1} ${box.value === "1" ? top : bottom} H${x2}${box.end < lastTime ? ` V${box.value === "1" ? bottom : top}` : ""}`} />
									) : (
										<>
											<rect x={x1} y={top} width={x2 - x1} height={18} />
											{x2 - x1 > 12 && (
												<svg x={x1} y={top} width={x2 - x1} height={18}>
													<text x={3} y={14}>{show(signal, box.value)}</text>
												</svg>
											)}
										</>
									)}
								</g>
							);
						})}
					</g>
				);
			})}
			{cursor !== undefined && <line className="wave-cursor" x1={toX(cursor)} x2={toX(cursor)} y1={20} y2={height} />}
		</svg>
	);
}

/** How one signal is shown: its radix, and the Q format when the radix is fixed point. */
interface SignalFormat {
	radix: Radix;
	q: string;
}

function formatFor(signal: Signal, formats: Record<string, SignalFormat>): SignalFormat {
	return formats[signal.name] ?? { radix: defaultRadix(signal.width), q: `Q1.${Math.max(0, signal.width - 1)}` };
}

/** Each shown signal's value at the cursor, with a radix picker (and Q format for fixed point). */
function CursorValues({
	signals,
	series,
	cursor,
	formats,
	onFormat,
	show,
}: {
	signals: Signal[];
	series: Map<string, Sample[]>;
	cursor: number | undefined;
	formats: Record<string, SignalFormat>;
	onFormat: (name: string, format: SignalFormat) => void;
	show: (signal: Signal, bits: string) => string;
}) {
	if (signals.length === 0) return null;
	return (
		<table className="wave-values" aria-label={t("Values at cursor")} data-contextual-target="rtl-wave-values">
			<thead>
				<tr><th>{t("Signal")}</th><th>{cursor === undefined ? "Value (click the waves to set the cursor)" : `Value at ${cursor}`}</th><th>{t("Radix")}</th></tr>
			</thead>
			<tbody>
				{signals.map(signal => {
					const format = formatFor(signal, formats);
					const bits = cursor === undefined ? undefined : valueAt(series.get(signal.id) ?? [], cursor);
					return (
						<tr key={signal.name}>
							<td>{signal.name}{signal.width > 1 ? ` [${signal.width - 1}:0]` : ""}</td>
							<td className="wave-value-cell">{bits === undefined ? "—" : show(signal, bits)}</td>
							<td>
								<select className="input" aria-label={`Radix for ${signal.name}`} value={format.radix} disabled={signal.width === 1}
									onChange={event => onFormat(signal.name, { ...format, radix: event.target.value as Radix })}>
									{radixChoices(signal.width).map(radix => <option key={radix} value={radix}>{radix}</option>)}
								</select>
								{format.radix === "fixed" && (
									<input className="input wave-q" aria-label={`Q format for ${signal.name}`} value={format.q} placeholder="Q1.15"
										onChange={event => onFormat(signal.name, { ...format, q: event.target.value })} />
								)}
							</td>
						</tr>
					);
				})}
			</tbody>
		</table>
	);
}

/** Display a VCD file with signal filtering, pan/zoom controls, a clickable time cursor, and values in a chosen radix. */
export function WaveView({ folder, path, focus, gtkwaveButton = true }: { folder: string; path: string; focus?: number; gtkwaveButton?: boolean }) {
	const [meta, setMeta] = useState<Page>();
	const [page, setPage] = useState<Page>();
	const [selected, setSelected] = useState<string[]>([]);
	const [search, setSearch] = useState("");
	const [range, setRange] = useState<TimeRange>({ from: 0, to: 1 });
	const [cursor, setCursor] = useState<number>();
	const [error, setError] = useState("");
	const [gtkwaveAvailable, setGtkwaveAvailable] = useState(false);
	const [formats, setFormats] = useState<Record<string, SignalFormat>>({});
	const show = (signal: Signal, bits: string) => {
		const { radix, q } = formatFor(signal, formats);
		return formatWaveValue(bits, signal.width, radix, q);
	};

	useEffect(() => {
		const abort = new AbortController();
		fetchWavePage(folder, path, abort.signal)
			.then(data => {
				setMeta(data);
				setSelected(data.signals.slice(0, 4).map(signal => signal.name));
			})
			.catch(err => {
				if (!abort.signal.aborted) setError(String(err));
			});
		return () => abort.abort();
	}, [folder, path]);

	useEffect(() => {
		if (!gtkwaveButton) return;
		const abort = new AbortController();
		fetch("/api/gtkwave", { signal: abort.signal })
			.then(res => res.ok ? res.json() as Promise<{ available?: boolean }> : { available: false })
			.then(data => setGtkwaveAvailable(Boolean(data.available)))
			.catch(() => {});
		return () => abort.abort();
	}, [gtkwaveButton]);

	const duration = Math.max(1, meta?.duration ?? 1);
	useEffect(() => {
		const hash = /^#t=(\d+(?:\.\d+)?)$/.exec(location.hash);
		const center = focus ?? (hash ? Number(hash[1]) : undefined);
		setCursor(center);
		setRange(center === undefined ? { from: 0, to: duration } : clampViewport(center, Math.max(10, duration / 10), duration));
	}, [focus, duration]);

	useEffect(() => {
		if (!meta) return;
		const abort = new AbortController();
		setPage(undefined);
		setError("");
		fetchWavePage(folder, path, abort.signal, {
			signals: selected.join(","),
			from: String(range.from),
			to: String(range.to),
		})
			.then(setPage)
			.catch(err => {
				if (!abort.signal.aborted) setError(String(err));
			});
		return () => abort.abort();
	}, [folder, path, selected, range, meta]);

	const series = useMemo(() => buildSignalSeries(page, range.from), [page, range.from]);
	const move = (center: number, span: number) => setRange(clampViewport(center, span, duration));
	const activeSignals = (meta?.signals ?? []).filter(signal => selected.includes(signal.name));
	const lastTime = page?.truncated ? page.changes.at(-1)!.time : range.to;

	function toggleSignal(name: string, checked: boolean): void {
		setSelected(prev => (checked ? [...prev, name] : prev.filter(item => item !== name)));
	}

	async function openInGtkWave(): Promise<void> {
		setError("");
		try {
			const res = await fetch("/api/gtkwave", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ folder, path }),
			});
			if (!res.ok) {
				const data = await res.json().catch(() => ({})) as { error?: string };
				setError(data.error ?? "Failed to open GTKWave.");
			}
		} catch (err) {
			setError(String(err));
		}
	}

	return (
		<section className="wave-view" aria-label={t("Wave")} data-contextual-target="rtl-wave-view">
			<header className="work-edit-heading">
				<strong>{t("Wave")}</strong>
				<span className="work-path">{path}</span>
				{meta && <span className="pill">{meta.timescale} / tick</span>}
				{gtkwaveButton && gtkwaveAvailable && (
					<button type="button" className="btn small" data-contextual-target="rtl-open-gtkwave" onClick={() => { void openInGtkWave(); }}>{t("Open in GTKWave")}</button>
				)}
			</header>
			{error && <p role="alert" className="tone-bad">{error}</p>}
			<div className="wave-body">
				<SignalSidebar
					signals={meta?.signals ?? []}
					selected={selected}
					search={search}
					onSearch={setSearch}
					onToggle={toggleSignal}
				/>
				<div className="wave-plot">
					<WaveToolbar range={range} duration={duration} cursor={cursor} onMove={move} />
					{page?.truncated && <p>Showing the first 20,000 changes. Zoom in for more detail.</p>}
					<WaveSvg
						activeSignals={activeSignals}
						series={series}
						range={range}
						lastTime={lastTime}
						cursor={cursor}
						onMove={move}
						onSelectCursor={setCursor}
						show={show}
					/>
					<CursorValues
						signals={activeSignals}
						series={series}
						cursor={cursor !== undefined && cursor <= lastTime ? cursor : undefined}
						formats={formats}
						onFormat={(name, format) => setFormats(prev => ({ ...prev, [name]: format }))}
						show={show}
					/>
				</div>
			</div>
		</section>
	);
}
