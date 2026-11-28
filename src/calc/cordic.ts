export interface CordicIteration {
	i: number;
	x: number;
	y: number;
	z: number;
}

export interface CordicRotationResult {
	iterations: CordicIteration[];
	gain: number;
	cos: number;
	sin: number;
	cosError: number;
	sinError: number;
}

export interface CordicVectoringResult {
	iterations: CordicIteration[];
	gain: number;
	magnitude: number;
	angle: number;
	magnitudeError: number;
	angleError: number;
}

function quantize(val: number, fracBits: number): number {
	const scale = Math.pow(2, fracBits);
	return Math.round(val * scale) / scale;
}

function validateCordicArgs(iterations: number, width: number): void {
	if (!Number.isInteger(iterations) || iterations < 1 || iterations > 48) {
		throw new Error(`Iterations ${iterations} must be an integer between 1 and 48.`);
	}
	if (!Number.isInteger(width) || width < 4 || width > 48) {
		throw new Error(`Width ${width} must be an integer between 4 and 48.`);
	}
}

export function cordicGain(iterations: number): number {
	let k = 1;
	for (let i = 0; i < iterations; i++) {
		k *= Math.sqrt(1 + Math.pow(2, -2 * i));
	}
	return k;
}

function wrapAngle(angle: number): number {
	let a = angle % (2 * Math.PI);
	if (a > Math.PI) a -= 2 * Math.PI;
	if (a < -Math.PI) a += 2 * Math.PI;
	return a;
}

/** Runs CORDIC in rotation mode to compute sin/cos of an angle (radians). */
export function cordicRotation(
	angleRad: number,
	iterations: number,
	width: number,
	compensate = true,
): CordicRotationResult {
	validateCordicArgs(iterations, width);
	if (!Number.isFinite(angleRad)) {
		throw new Error("Angle must be a finite number.");
	}
	// Reserve 3 bits for sign + integer part (up to ~+-4) so K (~1.646) fits without overflow.
	const fracBits = Math.max(1, width - 3);
	const gain = cordicGain(iterations);

	let z = wrapAngle(angleRad);
	let x = compensate ? quantize(1 / gain, fracBits) : 1;
	let y = 0;

	// Quadrant pre-rotation into [-pi/2, pi/2].
	if (z > Math.PI / 2) {
		z -= Math.PI;
		x = -x;
	} else if (z < -Math.PI / 2) {
		z += Math.PI;
		x = -x;
	}
	z = quantize(z, fracBits);

	const steps: CordicIteration[] = [];
	for (let i = 0; i < iterations; i++) {
		const d = z >= 0 ? 1 : -1;
		const shift = Math.pow(2, -i);
		const atanStep = quantize(Math.atan(shift), fracBits);
		const xNext = quantize(x - d * y * shift, fracBits);
		const yNext = quantize(y + d * x * shift, fracBits);
		const zNext = quantize(z - d * atanStep, fracBits);
		x = xNext;
		y = yNext;
		z = zNext;
		steps.push({ i, x, y, z });
	}

	const refCos = compensate ? Math.cos(angleRad) : Math.cos(angleRad) * gain;
	const refSin = compensate ? Math.sin(angleRad) : Math.sin(angleRad) * gain;
	return {
		iterations: steps,
		gain,
		cos: x,
		sin: y,
		cosError: Math.abs(x - refCos),
		sinError: Math.abs(y - refSin),
	};
}

/** Runs CORDIC in vectoring mode to compute magnitude and atan2(y, x). */
export function cordicVectoring(
	xIn: number,
	yIn: number,
	iterations: number,
	width: number,
	compensate = true,
): CordicVectoringResult {
	validateCordicArgs(iterations, width);
	if (!Number.isFinite(xIn) || !Number.isFinite(yIn)) {
		throw new Error("Inputs x and y must be finite numbers.");
	}
	const gain = cordicGain(iterations);
	const peak = Math.max(1, Math.hypot(xIn, yIn) * gain);
	const intBits = Math.max(3, Math.ceil(Math.log2(peak)) + 2);
	const fracBits = Math.max(1, width - intBits);
	const zFracBits = Math.max(1, width - 3);

	let x = quantize(xIn, fracBits);
	let y = quantize(yIn, fracBits);
	let z = 0;

	// Quadrant pre-rotation so x >= 0.
	if (x < 0) {
		x = -x;
		y = -y;
		z = quantize(yIn >= 0 ? Math.PI : -Math.PI, zFracBits);
		if (yIn === 0) z = quantize(Math.PI, zFracBits);
	}

	const steps: CordicIteration[] = [];
	for (let i = 0; i < iterations; i++) {
		const d = y >= 0 ? -1 : 1;
		const shift = Math.pow(2, -i);
		const atanStep = quantize(Math.atan(shift), zFracBits);
		const xNext = quantize(x - d * y * shift, fracBits);
		const yNext = quantize(y + d * x * shift, fracBits);
		const zNext = quantize(z - d * atanStep, zFracBits);
		x = xNext;
		y = yNext;
		z = zNext;
		steps.push({ i, x, y, z });
	}

	const magnitude = compensate ? x / gain : x;
	const refMag = compensate ? Math.hypot(xIn, yIn) : Math.hypot(xIn, yIn) * gain;
	const refAngle = Math.atan2(yIn, xIn);
	return {
		iterations: steps,
		gain,
		magnitude,
		angle: z,
		magnitudeError: Math.abs(magnitude - refMag),
		angleError: Math.abs(z - refAngle),
	};
}
