import { useEffect, useMemo, useState } from "react";
import { cordicRotation, cordicVectoring } from "../../../src/calc/cordic.ts";
import { computeCrc, CRC_PRESETS, generateCrcVerilog, generateCrcVhdl, parseInputBytes, type CrcConfig } from "../../../src/calc/crc.ts";
import { bitsToFloat, FIXED_PRESETS, floatToBits, type FloatKind } from "../../../src/calc/ieee.ts";
import { fixedToFloat, floatToFixed, type CodeBase, type OverflowMode, type RoundingMode } from "../../../src/calc/fixed.ts";
import { compareCsv } from "../../../src/calc/golden.ts";
import { bitSlice, convertNumber, parseIntegerInput, signExtend } from "../../../src/calc/numbers.ts";
import {
	accumulatorWidth,
	axiRange,
	bitGrowthAdd,
	bitGrowthMul,
	bramCount,
	clockConvert,
	dbToLinear,
	decimationRate,
	enobFromSinad,
	fifoDepth,
	idealSnr,
	linearToDb,
	mmcmSearch,
	ncoWord,
} from "../../../src/calc/sizing.ts";
import { api } from "../api.ts";
import { flattenTreeFiles, parseColumnList, parseCsvHeaders, parseFiniteNumber, parseIntInRange } from "./calc-helpers.ts";
import "./calculators.css";

type Section = "fixed" | "float" | "cordic" | "crc" | "numbers" | "sizing" | "golden";

const SECTIONS: Array<{ id: Section; label: string }> = [
	{ id: "fixed", label: "Fixed point" },
	{ id: "cordic", label: "CORDIC" },
	{ id: "crc", label: "CRC" },
	{ id: "numbers", label: "Numbers" },
	{ id: "float", label: "Float bits" },
	{ id: "sizing", label: "Sizing" },
	{ id: "golden", label: "Golden compare" },
];

function tryRun<T>(fn: () => T): { ok: true; data: T } | { ok: false; error: string } {
	try {
		return { ok: true, data: fn() };
	} catch (err) {
		return { ok: false, error: (err as Error).message };
	}
}

export function CalculatorsScreen({ folder }: { folder: string }) {
	const [section, setSection] = useState<Section>("fixed");

	return (
		<div className="calc-page">
			<div className="calc-header">
				<h1>Calculators</h1>
				<div className="calc-tabs" role="tablist" aria-label="Calculator sections">
					{SECTIONS.map((s) => (
						<button
							key={s.id}
							type="button"
							role="tab"
							aria-selected={section === s.id}
							aria-pressed={section === s.id}
							className="btn"
							onClick={() => setSection(s.id)}
						>
							{s.label}
						</button>
					))}
				</div>
			</div>

			{section === "fixed" && <FixedSection />}
			{section === "cordic" && <CordicSection />}
			{section === "crc" && <CrcSection />}
			{section === "numbers" && <NumbersSection />}
			{section === "float" && <FloatSection />}
			{section === "sizing" && <SizingSection />}
			{section === "golden" && <GoldenSection folder={folder} />}
		</div>
	);
}

function FixedSection() {
	const [dir, setDir] = useState<"f2q" | "q2f">("f2q");
	const [format, setFormat] = useState("Q1.15");
	const [value, setValue] = useState("0.5");
	const [code, setCode] = useState("4000");
	const [base, setBase] = useState<CodeBase>("hex");
	const [rounding, setRounding] = useState<RoundingMode>("half-even");
	const [overflow, setOverflow] = useState<OverflowMode>("saturate");

	const res = useMemo(() => tryRun(() => {
		if (dir === "f2q") {
			return floatToFixed(parseFiniteNumber(value, "Float value"), format, { rounding, overflow });
		}
		return fixedToFloat(code, format, undefined, base);
	}), [dir, format, value, code, base, rounding, overflow]);

	return (
		<div className="card calc-card">
			<div className="calc-actions">
				<button type="button" className="btn" aria-pressed={dir === "f2q"} onClick={() => setDir("f2q")}>Float to fixed</button>
				<button type="button" className="btn" aria-pressed={dir === "q2f"} onClick={() => setDir("q2f")}>Fixed to float</button>
			</div>
			<div className="calc-grid">
				<label className="field">
					Preset
					<select className="input" value={FIXED_PRESETS.some((p) => p.format === format) ? format : ""} onChange={(e) => { if (e.target.value) setFormat(e.target.value); }}>
						<option value="">Custom</option>
						{FIXED_PRESETS.map((p) => <option key={p.format} value={p.format} title={p.use}>{p.label}</option>)}
					</select>
				</label>
				<label className="field">
					Format (Q&lt;m&gt;.&lt;n&gt; or UQ)
					<input className="input mono" value={format} onChange={(e) => setFormat(e.target.value)} />
				</label>
				{dir === "f2q" ? (
					<>
						<label className="field">
							Float value
							<input className="input mono" value={value} onChange={(e) => setValue(e.target.value)} />
						</label>
						<label className="field">
							Rounding
							<select className="input" value={rounding} onChange={(e) => setRounding(e.target.value as RoundingMode)}>
								<option value="half-even">Round half-even</option>
								<option value="half-up">Round half-up</option>
								<option value="truncate">Truncate (floor)</option>
								<option value="toward-zero">Toward zero</option>
							</select>
						</label>
						<label className="field">
							Overflow
							<select className="input" value={overflow} onChange={(e) => setOverflow(e.target.value as OverflowMode)}>
								<option value="saturate">Saturate</option>
								<option value="wrap">Wrap</option>
							</select>
						</label>
					</>
				) : (
					<>
						<label className="field">
							Code
							<input className="input mono" value={code} onChange={(e) => setCode(e.target.value)} placeholder="4000, 0x4000 or 16'h4000" />
						</label>
						<label className="field">
							Plain digits are
							<select className="input" value={base} onChange={(e) => setBase(e.target.value as CodeBase)}>
								<option value="hex">Hexadecimal</option>
								<option value="bin">Binary</option>
								<option value="dec">Decimal</option>
							</select>
						</label>
					</>
				)}
			</div>
			{!res.ok ? <div className="calc-error">{res.error}</div> : (
				<div className="calc-result">
					<div className="calc-kv"><span>Signed decimal</span><strong className="mono">{res.data.signedCode.toString()}</strong></div>
					<div className="calc-kv"><span>Unsigned decimal</span><strong className="mono">{res.data.unsignedCode.toString()}</strong></div>
					<div className="calc-kv"><span>Signed binary</span><strong className="mono">{res.data.signedBinary}</strong></div>
					<div className="calc-kv"><span>Unsigned binary</span><strong className="mono">{res.data.unsignedBinary}</strong></div>
					<div className="calc-kv"><span>Hex</span><strong className="mono">{res.data.hex}</strong></div>
					<div className="calc-kv"><span>Value</span><strong className="mono">{res.data.value}</strong></div>
					{dir === "f2q" && <>
						<div className="calc-kv"><span>Error</span><strong className="mono">{res.data.error}</strong></div>
						<div className="calc-kv"><span>Saturated</span><strong>{res.data.saturated ? "Yes" : "No"}</strong></div>
					</>}
				</div>
			)}
		</div>
	);
}

function FloatSection() {
	const [dir, setDir] = useState<"f2b" | "b2f">("f2b");
	const [kind, setKind] = useState<FloatKind>("float32");
	const [value, setValue] = useState("1.0");
	const [bits, setBits] = useState("3F800000");
	const res = useMemo(() => tryRun(() => dir === "f2b"
		? floatToBits(parseFiniteNumber(value, "Value"), kind)
		: bitsToFloat(bits, kind)), [dir, kind, value, bits]);
	const use: Record<FloatKind, string> = {
		float32: "IEEE single: Vitis HLS float, Floating-Point IP, PS side",
		float16: "IEEE half: 1 sign, 5 exponent, 10 mantissa bits",
		bfloat16: "bfloat16: float32 range with 7 mantissa bits, used in ML (AIE, DPU)",
	};
	return (
		<div className="card calc-card">
			<div className="calc-actions">
				<button type="button" className="btn" aria-pressed={dir === "f2b"} onClick={() => setDir("f2b")}>Value to bits</button>
				<button type="button" className="btn" aria-pressed={dir === "b2f"} onClick={() => setDir("b2f")}>Bits to value</button>
			</div>
			<div className="calc-grid">
				<label className="field">
					Format
					<select className="input" value={kind} onChange={(e) => setKind(e.target.value as FloatKind)}>
						<option value="float32">float32</option>
						<option value="float16">float16 (half)</option>
						<option value="bfloat16">bfloat16</option>
					</select>
				</label>
				{dir === "f2b"
					? <label className="field">Value<input className="input mono" value={value} onChange={(e) => setValue(e.target.value)} /></label>
					: <label className="field">Bits (hex, 0b..., 32'h...)<input className="input mono" value={bits} onChange={(e) => setBits(e.target.value)} /></label>}
			</div>
			<p className="muted small">{use[kind]}</p>
			{!res.ok ? <div className="calc-error">{res.error}</div> : (
				<div className="calc-result">
					<div className="calc-kv"><span>Hex</span><strong className="mono">{res.data.hex}</strong></div>
					<div className="calc-kv"><span>Sign | exponent | mantissa</span><strong className="mono">{res.data.fields}</strong></div>
					<div className="calc-kv"><span>Value stored</span><strong className="mono">{String(res.data.value)}</strong></div>
					<div className="calc-kv"><span>Class</span><strong>{res.data.kind}</strong></div>
					{dir === "f2b" && <div className="calc-kv"><span>Error</span><strong className="mono">{res.data.error}</strong></div>}
				</div>
			)}
		</div>
	);
}

function CordicSection() {
	const [mode, setMode] = useState<"rotation" | "vectoring">("rotation");
	const [angle, setAngle] = useState("0.5235987756");
	const [xIn, setXIn] = useState("3");
	const [yIn, setYIn] = useState("4");
	const [iterations, setIterations] = useState("16");
	const [width, setWidth] = useState("18");
	const [compensate, setCompensate] = useState(true);

	const res = useMemo(() => tryRun(() => {
		const n = parseIntInRange(iterations, "Iterations", 1, 48);
		const w = parseIntInRange(width, "Width", 4, 48);
		if (mode === "rotation") {
			return { kind: "rotation" as const, out: cordicRotation(parseFiniteNumber(angle, "Angle"), n, w, compensate) };
		}
		return { kind: "vectoring" as const, out: cordicVectoring(parseFiniteNumber(xIn, "X"), parseFiniteNumber(yIn, "Y"), n, w, compensate) };
	}), [mode, angle, xIn, yIn, iterations, width, compensate]);

	return (
		<div className="card calc-card">
			<div className="calc-actions">
				<button type="button" className="btn" aria-pressed={mode === "rotation"} onClick={() => setMode("rotation")}>Rotation (sin/cos)</button>
				<button type="button" className="btn" aria-pressed={mode === "vectoring"} onClick={() => setMode("vectoring")}>Vectoring (mag/atan2)</button>
				<label className="check">
					<input type="checkbox" checked={compensate} onChange={(e) => setCompensate(e.target.checked)} />
					Compensate 1/K
				</label>
			</div>
			<div className="calc-grid">
				{mode === "rotation" ? (
					<label className="field">
						Angle (radians)
						<input className="input mono" value={angle} onChange={(e) => setAngle(e.target.value)} />
					</label>
				) : (
					<>
						<label className="field">
							X input
							<input className="input mono" value={xIn} onChange={(e) => setXIn(e.target.value)} />
						</label>
						<label className="field">
							Y input
							<input className="input mono" value={yIn} onChange={(e) => setYIn(e.target.value)} />
						</label>
					</>
				)}
				<label className="field">
					Iterations (1–48)
					<input className="input mono" value={iterations} onChange={(e) => setIterations(e.target.value)} />
				</label>
				<label className="field">
					Fixed-point width (4–48)
					<input className="input mono" value={width} onChange={(e) => setWidth(e.target.value)} />
				</label>
			</div>
			{!res.ok ? <div className="calc-error">{res.error}</div> : (
				<>
					<div className="calc-result">
						<div className="calc-kv"><span>Gain K</span><strong className="mono">{res.data.out.gain.toFixed(8)}</strong></div>
						{res.data.kind === "rotation" ? (
							<>
								<div className="calc-kv"><span>cos (err)</span><strong className="mono">{res.data.out.cos} ({res.data.out.cosError.toExponential(3)})</strong></div>
								<div className="calc-kv"><span>sin (err)</span><strong className="mono">{res.data.out.sin} ({res.data.out.sinError.toExponential(3)})</strong></div>
							</>
						) : (
							<>
								<div className="calc-kv"><span>Magnitude (err)</span><strong className="mono">{res.data.out.magnitude} ({res.data.out.magnitudeError.toExponential(3)})</strong></div>
								<div className="calc-kv"><span>Angle rad (err)</span><strong className="mono">{res.data.out.angle} ({res.data.out.angleError.toExponential(3)})</strong></div>
							</>
						)}
					</div>
					<div className="calc-table-wrap">
						<table className="calc-table">
							<thead><tr><th>i</th><th>x</th><th>y</th><th>z</th></tr></thead>
							<tbody>
								{res.data.out.iterations.map((s) => (
									<tr key={s.i}><td>{s.i}</td><td>{s.x}</td><td>{s.y}</td><td>{s.z}</td></tr>
								))}
							</tbody>
						</table>
					</div>
				</>
			)}
		</div>
	);
}

function CrcSection() {
	const [preset, setPreset] = useState("CRC-32");
	const [width, setWidth] = useState("32");
	const [poly, setPoly] = useState("0x04C11DB7");
	const [init, setInit] = useState("0xFFFFFFFF");
	const [xorout, setXorout] = useState("0xFFFFFFFF");
	const [refin, setRefin] = useState(true);
	const [refout, setRefout] = useState(true);
	const [input, setInput] = useState("123456789");
	const [inputMode, setInputMode] = useState<"text" | "hex">("text");
	const [dataWidth, setDataWidth] = useState("8");
	const [copied, setCopied] = useState("");

	const applyPreset = (name: string) => {
		setPreset(name);
		const p = CRC_PRESETS[name];
		if (!p) return;
		setWidth(String(p.width));
		setPoly("0x" + p.poly.toString(16).toUpperCase());
		setInit("0x" + p.init.toString(16).toUpperCase());
		setXorout("0x" + p.xorout.toString(16).toUpperCase());
		setRefin(p.refin);
		setRefout(p.refout);
	};

	const res = useMemo(() => tryRun(() => {
		const cfg: CrcConfig = {
			width: parseIntInRange(width, "Width", 1, 64),
			poly: parseIntegerInput(poly),
			init: parseIntegerInput(init),
			refin,
			refout,
			xorout: parseIntegerInput(xorout),
		};
		const crc = computeCrc(parseInputBytes(input, inputMode), cfg);
		const d = parseIntInRange(dataWidth, "Data width", 1, 128);
		const verilog = generateCrcVerilog(cfg, d);
		const vhdl = generateCrcVhdl(cfg, d);
		return { crc, verilog, vhdl };
	}), [width, poly, init, refin, refout, xorout, input, inputMode, dataWidth]);

	const copy = async (label: string, text: string) => {
		try {
			await navigator.clipboard.writeText(text);
			setCopied(label);
			window.setTimeout(() => setCopied(""), 1500);
		} catch {
			setCopied("Clipboard unavailable");
		}
	};

	return (
		<div className="card calc-card">
			<div className="calc-grid">
				<label className="field">
					Preset
					<select className="input" value={preset} onChange={(e) => applyPreset(e.target.value)}>
						{Object.keys(CRC_PRESETS).map((name) => <option key={name} value={name}>{name}</option>)}
						<option value="custom">Custom</option>
					</select>
				</label>
				<label className="field">
					Width (1–64)
					<input className="input mono" value={width} onChange={(e) => { setPreset("custom"); setWidth(e.target.value); }} />
				</label>
				<label className="field">
					Polynomial
					<input className="input mono" value={poly} onChange={(e) => { setPreset("custom"); setPoly(e.target.value); }} />
				</label>
				<label className="field">
					Init
					<input className="input mono" value={init} onChange={(e) => { setPreset("custom"); setInit(e.target.value); }} />
				</label>
				<label className="field">
					XorOut
					<input className="input mono" value={xorout} onChange={(e) => { setPreset("custom"); setXorout(e.target.value); }} />
				</label>
				<label className="field">
					Parallel data width D
					<input className="input mono" value={dataWidth} onChange={(e) => setDataWidth(e.target.value)} />
				</label>
			</div>
			<div className="calc-actions">
				<label className="check"><input type="checkbox" checked={refin} onChange={(e) => { setPreset("custom"); setRefin(e.target.checked); }} />Reflect in</label>
				<label className="check"><input type="checkbox" checked={refout} onChange={(e) => { setPreset("custom"); setRefout(e.target.checked); }} />Reflect out</label>
				<select className="input" value={inputMode} onChange={(e) => setInputMode(e.target.value as "text" | "hex")}>
					<option value="text">Text input</option>
					<option value="hex">Hex bytes</option>
				</select>
				<input className="input mono" style={{ flex: 1 }} value={input} onChange={(e) => setInput(e.target.value)} placeholder="123456789 or 31 32 33..." />
			</div>
			{!res.ok ? <div className="calc-error">{res.error}</div> : (
				<>
					<div className="calc-result">
						<div className="calc-kv"><span>CRC hex</span><strong className="mono">{res.data.crc.hex}</strong></div>
						<div className="calc-kv"><span>CRC binary</span><strong className="mono">{res.data.crc.binary}</strong></div>
					</div>
					<div className="calc-actions">
						<button type="button" className="btn" onClick={() => void copy("Verilog", res.data.verilog)}>Copy Verilog</button>
						<button type="button" className="btn" onClick={() => void copy("VHDL", res.data.vhdl)}>Copy VHDL</button>
						{copied && <span className="pill ok">{copied === "Clipboard unavailable" ? copied : `Copied ${copied}`}</span>}
					</div>
					<pre className="calc-code">{res.data.verilog}</pre>
				</>
			)}
		</div>
	);
}

function NumbersSection() {
	const [value, setValue] = useState("-5");
	const [width, setWidth] = useState("8");
	const [extendTo, setExtendTo] = useState("16");
	const [sliceHi, setSliceHi] = useState("7");
	const [sliceLo, setSliceLo] = useState("0");

	const res = useMemo(() => tryRun(() => {
		const w = parseIntInRange(width, "Width", 1, 64);
		const base = convertNumber(value, w);
		const ext = extendTo.trim() ? signExtend(value, w, parseIntInRange(extendTo, "Extend width", w, 64)) : null;
		const slice = sliceHi.trim() && sliceLo.trim()
			? bitSlice(value, w, parseIntInRange(sliceHi, "Slice hi", 0, w - 1), parseIntInRange(sliceLo, "Slice lo", 0, w - 1))
			: null;
		return { base, ext, slice };
	}), [value, width, extendTo, sliceHi, sliceLo]);

	return (
		<div className="card calc-card">
			<div className="calc-grid">
				<label className="field">Value (dec, 0x, 0b)<input className="input mono" value={value} onChange={(e) => setValue(e.target.value)} /></label>
				<label className="field">Width (1–64)<input className="input mono" value={width} onChange={(e) => setWidth(e.target.value)} /></label>
				<label className="field">Sign-extend to<input className="input mono" value={extendTo} onChange={(e) => setExtendTo(e.target.value)} /></label>
				<label className="field">Slice hi<input className="input mono" value={sliceHi} onChange={(e) => setSliceHi(e.target.value)} /></label>
				<label className="field">Slice lo<input className="input mono" value={sliceLo} onChange={(e) => setSliceLo(e.target.value)} /></label>
			</div>
			{!res.ok ? <div className="calc-error">{res.error}</div> : (
				<div className="calc-result">
					<div className="calc-kv"><span>Hex</span><strong className="mono">{res.data.base.hex}</strong></div>
					<div className="calc-kv"><span>Binary</span><strong className="mono">{res.data.base.binary}</strong></div>
					<div className="calc-kv"><span>Signed</span><strong className="mono">{res.data.base.signed.toString()}</strong></div>
					<div className="calc-kv"><span>Unsigned</span><strong className="mono">{res.data.base.unsigned.toString()}</strong></div>
					{res.data.ext && <div className="calc-kv"><span>Sign-extended ({res.data.ext.width}b)</span><strong className="mono">{res.data.ext.hex} ({res.data.ext.signed.toString()})</strong></div>}
					{res.data.slice && <div className="calc-kv"><span>Slice [{sliceHi}:{sliceLo}]</span><strong className="mono">{res.data.slice.hex} ({res.data.slice.unsigned.toString()})</strong></div>}
				</div>
			)}
		</div>
	);
}

function SizingSection() {
	const [op, setOp] = useState<"growth" | "clock" | "mmcm" | "fifo" | "rfdsp" | "bram" | "axi">("mmcm");
	const [a, setA] = useState("100");
	const [b, setB] = useState("250");
	const [c, setC] = useState("64");
	const [d, setD] = useState("0");

	const res = useMemo(() => tryRun(() => {
		switch (op) {
			case "growth": {
				const w1 = parseIntInRange(a, "Width A", 1, 256);
				const w2 = parseIntInRange(b, "Width B", 1, 256);
				const terms = parseIntInRange(c, "Terms", 1, 1000000);
				return [
					["Add N terms", `${bitGrowthAdd(w1, terms)} bits`],
					["Multiply A×B", `${bitGrowthMul(w1, w2)} bits`],
					["Accumulator (N products)", `${accumulatorWidth(w1, w2, terms)} bits`],
				];
			}
			case "clock": {
				const freq = clockConvert({ freqMhz: parseFiniteNumber(a, "Frequency (MHz)") });
				const per = clockConvert({ periodNs: parseFiniteNumber(b, "Period (ns)") });
				return [
					[`${freq.freqMhz} MHz`, `${freq.periodNs.toFixed(4)} ns`],
					[`${per.periodNs} ns`, `${per.freqMhz.toFixed(4)} MHz`],
				];
			}
			case "mmcm": {
				const matches = mmcmSearch({
					fInMhz: parseFiniteNumber(a, "fIn (MHz)"),
					fOutMhz: parseFiniteNumber(b, "fOut (MHz)"),
					vcoMinMhz: c.trim() ? parseFiniteNumber(c, "VCO min") : 800,
					vcoMaxMhz: d.trim() ? parseFiniteNumber(d, "VCO max") : 1600,
				});
				if (matches.length === 0) throw new Error("No valid MMCM M/D/O found within VCO limits.");
				return matches.map((m) => [
					`M=${m.m}, D=${m.d}, O=${m.o}`,
					`fVCO=${m.fVcoMhz.toFixed(1)} MHz, fOut=${m.fOutMhz.toFixed(4)} MHz (${m.errorPpm.toFixed(1)} ppm)`,
				]);
			}
			case "fifo": {
				const out = fifoDepth({
					writeRateMhz: parseFiniteNumber(a, "Write rate (MHz)"),
					readRateMhz: parseFiniteNumber(b, "Read rate (MHz)"),
					burstLength: parseIntInRange(c, "Burst length", 1, 10000000),
					idleCycles: parseIntInRange(d || "0", "Idle cycles", 0, 10000000),
				});
				return [
					["Minimum depth", String(out.depth)],
					["Recommended pow2", String(out.recommendedPow2)],
					["Sustainable", out.sustainable ? "Yes" : "No (overflows over time)"],
				];
			}
			case "rfdsp": {
				const bits = parseFiniteNumber(a, "ADC/DAC bits");
				const fs = parseFiniteNumber(b, "Sample rate (MHz)");
				const fNco = parseFiniteNumber(c, "NCO target (MHz)");
				const dec = parseIntInRange(d || "1", "Decimation", 1, 1000000);
				const nco = ncoWord(fNco, fs, 32);
				return [
					["Ideal SNR", `${idealSnr(bits).toFixed(2)} dB`],
					["ENOB (at ideal SNR)", `${enobFromSinad(idealSnr(bits)).toFixed(2)} bits`],
					["+20 dB amp / pwr", `${dbToLinear(20, "amplitude")}x / ${dbToLinear(20, "power")}x`],
					["10x amp in dB", `${linearToDb(10, "amplitude").toFixed(2)} dB`],
					["32-bit NCO FTW", `${nco.ftwHex} (err ${nco.errorHz.toFixed(2)} Hz)`],
					["Decimated rate", `${decimationRate(fs, dec)} MHz`],
				];
			}
			case "bram": {
				const out = bramCount(parseIntInRange(a, "Width", 1, 4096), parseIntInRange(b, "Depth", 1, 10000000));
				return [
					["Total bits", String(out.totalBits)],
					["BRAM36", `${out.bram36} (${out.bram36Aspect})`],
					["BRAM18", `${out.bram18} (${out.bram18Aspect})`],
					["URAM288", `${out.uram} (4096x72)`],
				];
			}
			case "axi": {
				const out = axiRange(a, b);
				return [
					["Base", out.baseHex],
					["End (inclusive)", out.endHex],
					["Next address", out.nextHex],
					["Size (bytes)", out.sizeBytes.toString()],
					["Aligned", out.aligned ? "Yes" : "No"],
				];
			}
		}
	}), [op, a, b, c, d]);

	const labels: Record<typeof op, [string, string, string, string]> = {
		growth: ["Width A", "Width B", "Terms N", "(unused)"],
		clock: ["Freq (MHz)", "Period (ns)", "(unused)", "(unused)"],
		mmcm: ["fIn (MHz)", "fOut (MHz)", "VCO min (MHz)", "VCO max (MHz)"],
		fifo: ["Write rate (MHz)", "Read rate (MHz)", "Burst length", "Idle cycles"],
		rfdsp: ["Bits (SNR)", "Sample rate (MHz)", "NCO target (MHz)", "Decimation"],
		bram: ["Width (bits)", "Depth (words)", "(unused)", "(unused)"],
		axi: ["Base (hex/int)", "Size (bytes)", "(unused)", "(unused)"],
	};
	const [la, lb, lc, ld] = labels[op];

	const selectOp = (next: typeof op) => {
		setOp(next);
		if (next === "mmcm") { setA("100"); setB("250"); setC("800"); setD("1600"); }
		else if (next === "bram") { setA("32"); setB("4096"); }
		else if (next === "axi") { setA("0x40000000"); setB("0x10000"); }
		else if (next === "fifo") { setA("200"); setB("100"); setC("64"); setD("100"); }
		else if (next === "rfdsp") { setA("14"); setB("1000"); setC("100"); setD("8"); }
		else if (next === "growth") { setA("16"); setB("18"); setC("64"); }
		else if (next === "clock") { setA("250"); setB("4"); }
	};

	return (
		<div className="card calc-card">
			<div className="calc-actions">
				{([
					["mmcm", "MMCM/PLL"],
					["growth", "Bit growth"],
					["clock", "Clock"],
					["fifo", "FIFO depth"],
					["rfdsp", "RF/DSP"],
					["bram", "BRAM/URAM"],
					["axi", "AXI range"],
				] as const).map(([id, label]) => (
					<button key={id} type="button" className="btn" aria-pressed={op === id} onClick={() => selectOp(id)}>{label}</button>
				))}
			</div>
			<div className="calc-grid">
				<label className="field">{la}<input className="input mono" value={a} onChange={(e) => setA(e.target.value)} /></label>
				<label className="field">{lb}<input className="input mono" value={b} onChange={(e) => setB(e.target.value)} /></label>
				{lc !== "(unused)" && <label className="field">{lc}<input className="input mono" value={c} onChange={(e) => setC(e.target.value)} /></label>}
				{ld !== "(unused)" && <label className="field">{ld}<input className="input mono" value={d} onChange={(e) => setD(e.target.value)} /></label>}
			</div>
			{!res.ok ? <div className="calc-error">{res.error}</div> : (
				<div className="calc-result">
					{res.data.map(([k, v]) => <div key={k} className="calc-kv"><span>{k}</span><strong className="mono">{v}</strong></div>)}
				</div>
			)}
		</div>
	);
}

function GoldenSection({ folder }: { folder: string }) {
	const [files, setFiles] = useState<string[]>([]);
	const [simPath, setSimPath] = useState("");
	const [goldPath, setGoldPath] = useState("");
	const [simText, setSimText] = useState("");
	const [goldText, setGoldText] = useState("");
	const [columns, setColumns] = useState("");
	const [keyColumn, setKeyColumn] = useState("");
	const [tolerance, setTolerance] = useState("0");
	const [lsb, setLsb] = useState("1");
	const [loadError, setLoadError] = useState("");

	useEffect(() => {
		if (!folder) return;
		api.tree(folder).then(
			(tree) => {
				const list = flattenTreeFiles(tree);
				setFiles(list);
				setLoadError("");
			},
			(err: Error) => setLoadError(err.message),
		);
	}, [folder]);

	useEffect(() => {
		if (!folder || !simPath) { setSimText(""); return; }
		api.readFile(folder, simPath).then(
			(r) => {
				setSimText(r.text);
				if (!columns) {
					const hdr = parseCsvHeaders(r.text);
					if (hdr.length > 0) setColumns(hdr.join(", "));
				}
			},
			(err: Error) => setLoadError(err.message),
		);
	}, [folder, simPath]);

	useEffect(() => {
		if (!folder || !goldPath) { setGoldText(""); return; }
		api.readFile(folder, goldPath).then(
			(r) => setGoldText(r.text),
			(err: Error) => setLoadError(err.message),
		);
	}, [folder, goldPath]);

	const res = useMemo(() => {
		if (!simText || !goldText) return null;
		return tryRun(() => compareCsv(simText, goldText, {
			columns: parseColumnList(columns),
			...(keyColumn.trim() ? { keyColumn: keyColumn.trim() } : {}),
			tolerance: parseFiniteNumber(tolerance, "Tolerance"),
			lsb: parseFiniteNumber(lsb, "LSB"),
			simFile: simPath,
		}));
	}, [simText, goldText, columns, keyColumn, tolerance, lsb, simPath]);

	return (
		<div className="card calc-card">
			<div className="calc-grid">
				<label className="field">
					Simulation CSV
					<select className="input" value={simPath} onChange={(e) => setSimPath(e.target.value)}>
						<option value="">Select file…</option>
						{files.map((f) => <option key={f} value={f}>{f}</option>)}
					</select>
				</label>
				<label className="field">
					Golden CSV
					<select className="input" value={goldPath} onChange={(e) => setGoldPath(e.target.value)}>
						<option value="">Select file…</option>
						{files.map((f) => <option key={f} value={f}>{f}</option>)}
					</select>
				</label>
				<label className="field">
					Columns (comma-separated)
					<input className="input mono" value={columns} onChange={(e) => setColumns(e.target.value)} />
				</label>
				<label className="field">
					Key column (optional)
					<input className="input mono" value={keyColumn} onChange={(e) => setKeyColumn(e.target.value)} placeholder="row order if blank" />
				</label>
				<label className="field">
					Tolerance (LSBs)
					<input className="input mono" value={tolerance} onChange={(e) => setTolerance(e.target.value)} />
				</label>
				<label className="field">
					LSB value
					<input className="input mono" value={lsb} onChange={(e) => setLsb(e.target.value)} />
				</label>
			</div>
			{loadError && <div className="calc-error">{loadError}</div>}
			{res && !res.ok && <div className="calc-error">{res.error}</div>}
			{res && res.ok && (
				<div className="calc-result">
					<div className="calc-kv">
						<span>Result</span>
						<span className={res.data.pass ? "pill ok" : "pill bad"}>{res.data.pass ? "Pass" : "Fail"}</span>
					</div>
					<div className="calc-kv"><span>Compared</span><strong className="mono">{res.data.compared}</strong></div>
					<div className="calc-kv"><span>Mismatches</span><strong className="mono">{res.data.mismatchCount}</strong></div>
					{res.data.largestDiff && (
						<div className="calc-kv">
							<span>Largest diff</span>
							<strong className="mono">{res.data.largestDiff.diff} (row {res.data.largestDiff.row}, {res.data.largestDiff.column})</strong>
						</div>
					)}
					{res.data.firstMismatch && (
						<div className="calc-kv">
							<span>First mismatch</span>
							<strong className="mono">row {res.data.firstMismatch.row} ({res.data.firstMismatch.column}): got {res.data.firstMismatch.got}, want {res.data.firstMismatch.want}</strong>
						</div>
					)}
				</div>
			)}
		</div>
	);
}
