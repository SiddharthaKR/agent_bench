export interface ClockResult {
	freqMhz: number;
	periodNs: number;
}

export interface MmcmMatch {
	m: number;
	d: number;
	o: number;
	fVcoMhz: number;
	fOutMhz: number;
	errorMhz: number;
	errorPpm: number;
}

export interface FifoDepthResult {
	depth: number;
	recommendedPow2: number;
	sustainable: boolean;
}

export interface NcoResult {
	ftw: bigint;
	ftwHex: string;
	actualFreqMhz: number;
	errorHz: number;
}

export interface BramAspect {
	depth: number;
	width: number;
}

/** UltraScale+ memory primitive aspect ratios (Simple Dual Port / max width modes). */
export const ULTRASCALE_BRAM36_ASPECTS: readonly BramAspect[] = [
	{ depth: 32768, width: 1 },
	{ depth: 16384, width: 2 },
	{ depth: 8192, width: 4 },
	{ depth: 4096, width: 9 },
	{ depth: 2048, width: 18 },
	{ depth: 1024, width: 36 },
	{ depth: 512, width: 72 },
];

export const ULTRASCALE_BRAM18_ASPECTS: readonly BramAspect[] = [
	{ depth: 16384, width: 1 },
	{ depth: 8192, width: 2 },
	{ depth: 4096, width: 4 },
	{ depth: 2048, width: 9 },
	{ depth: 1024, width: 18 },
	{ depth: 512, width: 36 },
];

export const ULTRASCALE_URAM_ASPECT: BramAspect = { depth: 4096, width: 72 };

export interface BramCountResult {
	bram36: number;
	bram36Aspect: string;
	bram18: number;
	bram18Aspect: string;
	uram: number;
	totalBits: number;
}

export interface AxiRangeResult {
	baseHex: string;
	endHex: string;
	nextHex: string;
	sizeBytes: bigint;
	aligned: boolean;
}

export function bitGrowthAdd(width: number, terms: number): number {
	if (!Number.isInteger(width) || width < 1) throw new Error("Width must be >= 1.");
	if (!Number.isInteger(terms) || terms < 1) throw new Error("Terms must be >= 1.");
	return width + Math.ceil(Math.log2(terms));
}

export function bitGrowthMul(aWidth: number, bWidth: number): number {
	if (!Number.isInteger(aWidth) || aWidth < 1 || !Number.isInteger(bWidth) || bWidth < 1) {
		throw new Error("Operand widths must be >= 1.");
	}
	return aWidth + bWidth;
}

export function accumulatorWidth(aWidth: number, bWidth: number, terms: number): number {
	return bitGrowthAdd(bitGrowthMul(aWidth, bWidth), terms);
}

export function clockConvert(input: { freqMhz?: number; periodNs?: number }): ClockResult {
	if (input.freqMhz !== undefined) {
		if (!Number.isFinite(input.freqMhz) || input.freqMhz <= 0) throw new Error("Frequency must be > 0 MHz.");
		return { freqMhz: input.freqMhz, periodNs: 1000 / input.freqMhz };
	}
	if (input.periodNs !== undefined) {
		if (!Number.isFinite(input.periodNs) || input.periodNs <= 0) throw new Error("Period must be > 0 ns.");
		return { freqMhz: 1000 / input.periodNs, periodNs: input.periodNs };
	}
	throw new Error("Provide either freqMhz or periodNs.");
}

export function mmcmSearch(opts: {
	fInMhz: number;
	fOutMhz: number;
	vcoMinMhz?: number;
	vcoMaxMhz?: number;
	pfdMinMhz?: number;
	pfdMaxMhz?: number;
	limit?: number;
}): MmcmMatch[] {
	const {
		fInMhz,
		fOutMhz,
		vcoMinMhz = 800,
		vcoMaxMhz = 1600,
		pfdMinMhz = 10,
		pfdMaxMhz = 450,
		limit = 5,
	} = opts;
	if (!(fInMhz > 0) || !(fOutMhz > 0)) throw new Error("Input and target frequencies must be > 0.");
	if (vcoMinMhz <= 0 || vcoMaxMhz < vcoMinMhz) throw new Error("Invalid VCO limits.");

	const matches: MmcmMatch[] = [];
	const dMin = Math.max(1, Math.ceil(fInMhz / pfdMaxMhz));
	const dMax = Math.min(106, Math.floor(fInMhz / pfdMinMhz));

	for (let d = dMin; d <= dMax; d++) {
		const fPfd = fInMhz / d;
		const mMin = Math.max(2, Math.ceil(vcoMinMhz / fPfd));
		const mMax = Math.min(64, Math.floor(vcoMaxMhz / fPfd));
		for (let m = mMin; m <= mMax; m++) {
			const fVco = fPfd * m;
			const oIdeal = fVco / fOutMhz;
			for (const o of new Set([Math.floor(oIdeal), Math.ceil(oIdeal)])) {
				if (o < 1 || o > 128) continue;
				const fActual = fVco / o;
				const errorMhz = Math.abs(fActual - fOutMhz);
				const errorPpm = (errorMhz / fOutMhz) * 1e6;
				matches.push({ m, d, o, fVcoMhz: fVco, fOutMhz: fActual, errorMhz, errorPpm });
			}
		}
	}

	matches.sort((a, b) => a.errorMhz - b.errorMhz || a.d - b.d || a.m - b.m);
	return matches.slice(0, limit);
}

export function fifoDepth(opts: {
	writeRateMhz: number;
	readRateMhz: number;
	burstLength: number;
	idleCycles?: number;
}): FifoDepthResult {
	const { writeRateMhz, readRateMhz, burstLength, idleCycles = 0 } = opts;
	if (writeRateMhz <= 0 || readRateMhz <= 0 || burstLength < 1 || idleCycles < 0) {
		throw new Error("Rates must be > 0, burstLength >= 1, and idleCycles >= 0.");
	}
	const readDuringBurst = burstLength * Math.min(1, readRateMhz / writeRateMhz);
	const depth = Math.max(1, Math.ceil(burstLength - readDuringBurst));
	const recommendedPow2 = Math.pow(2, Math.ceil(Math.log2(depth)));
	const avgWriteRate = (burstLength * writeRateMhz) / (burstLength + idleCycles);
	return {
		depth,
		recommendedPow2,
		sustainable: avgWriteRate <= readRateMhz,
	};
}

export function idealSnr(bits: number): number {
	if (!Number.isFinite(bits) || bits <= 0) throw new Error("Bits must be > 0.");
	return 6.02 * bits + 1.76;
}

export function enobFromSinad(sinadDb: number): number {
	if (!Number.isFinite(sinadDb)) throw new Error("SINAD must be finite.");
	return (sinadDb - 1.76) / 6.02;
}

export function dbToLinear(db: number, kind: "power" | "amplitude"): number {
	if (!Number.isFinite(db)) throw new Error("dB value must be finite.");
	return Math.pow(10, db / (kind === "power" ? 10 : 20));
}

export function linearToDb(value: number, kind: "power" | "amplitude"): number {
	if (!Number.isFinite(value) || value <= 0) throw new Error("Linear value must be > 0.");
	return (kind === "power" ? 10 : 20) * Math.log10(value);
}

export function ncoWord(targetFreqMhz: number, sampleRateMhz: number, phaseBits: number): NcoResult {
	if (sampleRateMhz <= 0 || targetFreqMhz < 0 || !Number.isInteger(phaseBits) || phaseBits < 1 || phaseBits > 64) {
		throw new Error("Invalid NCO parameters (phaseBits 1..64, sampleRateMhz > 0).");
	}
	const twoPow = Math.pow(2, phaseBits);
	const ftwNum = Math.round((targetFreqMhz / sampleRateMhz) * twoPow);
	const mask = (1n << BigInt(phaseBits)) - 1n;
	const ftw = BigInt(ftwNum) & mask;
	const actualFreqMhz = (Number(ftw) * sampleRateMhz) / twoPow;
	const hexDigits = Math.ceil(phaseBits / 4);
	return {
		ftw,
		ftwHex: "0x" + ftw.toString(16).toUpperCase().padStart(hexDigits, "0"),
		actualFreqMhz,
		errorHz: (actualFreqMhz - targetFreqMhz) * 1e6,
	};
}

export function decimationRate(sampleRateMhz: number, factor: number): number {
	if (sampleRateMhz <= 0 || !Number.isInteger(factor) || factor < 1) {
		throw new Error("Sample rate must be > 0 and decimation factor must be >= 1.");
	}
	return sampleRateMhz / factor;
}

function bestPrimitiveCount(width: number, depth: number, aspects: readonly BramAspect[]): { count: number; aspect: string } {
	let best = Infinity;
	let bestAspect = "";
	for (const a of aspects) {
		const count = Math.ceil(depth / a.depth) * Math.ceil(width / a.width);
		if (count < best) {
			best = count;
			bestAspect = `${a.depth}x${a.width}`;
		}
	}
	return { count: best, aspect: bestAspect };
}

export function bramCount(width: number, depth: number): BramCountResult {
	if (!Number.isInteger(width) || width < 1 || !Number.isInteger(depth) || depth < 1) {
		throw new Error("Width and depth must be positive integers.");
	}
	const b36 = bestPrimitiveCount(width, depth, ULTRASCALE_BRAM36_ASPECTS);
	const b18 = bestPrimitiveCount(width, depth, ULTRASCALE_BRAM18_ASPECTS);
	const uram = Math.ceil(depth / ULTRASCALE_URAM_ASPECT.depth) * Math.ceil(width / ULTRASCALE_URAM_ASPECT.width);
	return {
		bram36: b36.count,
		bram36Aspect: b36.aspect,
		bram18: b18.count,
		bram18Aspect: b18.aspect,
		uram,
		totalBits: width * depth,
	};
}

export function axiRange(baseInput: string | number | bigint, sizeInput: string | number | bigint): AxiRangeResult {
	const base = typeof baseInput === "bigint" ? baseInput : BigInt(baseInput);
	const size = typeof sizeInput === "bigint" ? sizeInput : BigInt(sizeInput);
	if (base < 0n || size <= 0n) {
		throw new Error("Base address must be >= 0 and size must be > 0.");
	}
	const end = base + size - 1n;
	const next = base + size;
	const isPow2 = (size & (size - 1n)) === 0n;
	const aligned = isPow2 && base % size === 0n;
	const pad = (v: bigint) => "0x" + v.toString(16).toUpperCase().padStart(8, "0");
	return {
		baseHex: pad(base),
		endHex: pad(end),
		nextHex: pad(next),
		sizeBytes: size,
		aligned,
	};
}
