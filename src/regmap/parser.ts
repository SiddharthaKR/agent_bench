// Parses and validates register-map YAML specifications for regmap_generate.

export interface Field {
	name: string;
	hi: number;
	lo: number;
	reset: bigint;
	doc: string;
}

export interface Register {
	name: string;
	offset: number;
	access: string;
	fields: Field[];
}

export interface Spec {
	name: string;
	width: number;
	base: number;
	registers: Register[];
}

interface RawRegister {
	attrs: Record<string, string>;
	fields: Record<string, string>[];
}

const VALID_ACCESS_MODES = new Set(["rw", "ro", "wo", "rw1c"]);
const VALID_FIELD_KEYS = new Set(["name", "bits", "reset", "doc"]);

function parseInlineObject(input: string, where: string): Record<string, string> {
	const pairs: Record<string, string> = Object.create(null);
	const part = /\s*(\w+)\s*:\s*("(?:[^"\\]|\\.)*"|[^,{}"]+?)\s*(,|$)/gy;
	let at = 0;

	while (at < input.length) {
		part.lastIndex = at;
		const match = part.exec(input);
		if (!match || Object.hasOwn(pairs, match[1]!)) {
			throw Error(where + ": invalid or duplicate key.");
		}
		const key = match[1]!;
		const rawValue = match[2]!;
		pairs[key] = rawValue.startsWith('"') ? JSON.parse(rawValue) : rawValue.trim();
		at = part.lastIndex;
	}
	return pairs;
}

function requireIdentifier(name: string, where: string): string {
	if (!name || !/^[A-Za-z_]\w*$/.test(name)) {
		throw Error(where + ": invalid identifier.");
	}
	return name;
}

function parseUnsignedInt(raw: string | undefined, where: string): bigint {
	if (!raw || !/^(0x[0-9a-f]+|\d+)$/i.test(raw)) {
		throw Error(where + ": expected an unsigned integer.");
	}
	return BigInt(raw);
}

function parseYamlLines(text: string): { top: Record<string, string>; rawRegisters: RawRegister[] } {
	const top: Record<string, string> = Object.create(null);
	const rawRegisters: RawRegister[] = [];
	let inRegisters = false;
	let inFields = false;

	for (const [index, rawLine] of text.split(/\r?\n/).entries()) {
		// Strip comments outside double-quoted strings.
		const line = rawLine.replace(/"(?:[^"\\]|\\.)*"|#.*/g, match => (match.startsWith("#") ? "" : match)).trimEnd();
		if (!line.trim()) continue;
		const where = "Line " + (index + 1);

		if (line === "registers:" && !inRegisters) {
			inRegisters = true;
			continue;
		}
		const match = /^( *)(- )?(\w+):\s*(.+)$/.exec(line);
		const currentReg = rawRegisters.at(-1);

		if (!inRegisters && match && !match[1] && !match[2] && ["name", "base", "data_width"].includes(match[3]!)) {
			if (Object.hasOwn(top, match[3]!)) throw Error(where + ": duplicate key.");
			top[match[3]!] = match[4]!;
		} else if (inRegisters && match && match[1]?.length === 2 && match[2] && match[3] === "name") {
			rawRegisters.push({ attrs: { name: match[4]! }, fields: [] });
			inFields = false;
		} else if (currentReg && line === "    fields:" && !inFields) {
			inFields = true;
		} else if (
			currentReg &&
			!inFields &&
			match &&
			match[1]?.length === 4 &&
			!match[2] &&
			["offset", "access"].includes(match[3]!) &&
			!Object.hasOwn(currentReg.attrs, match[3]!)
		) {
			currentReg.attrs[match[3]!] = match[4]!;
		} else if (currentReg && inFields && /^      - \{.*\}$/.test(line)) {
			currentReg.fields.push(parseInlineObject(line.slice(line.indexOf("{") + 1, -1), where));
		} else {
			throw Error(where + " (" + (currentReg?.attrs.name ?? "map") + "): unsupported register map syntax.");
		}
	}
	return { top, rawRegisters };
}

function validateField(
	rawField: Record<string, string>,
	regName: string,
	width: number,
	usedBits: { mask: bigint },
	seenPorts: Set<string>,
): Field {
	const where = regName + "." + (rawField.name ?? "?");
	const fieldName = requireIdentifier(rawField.name ?? "", where);
	const bitsMatch = /^(\d+)(?::(\d+))?$/.exec(rawField.bits ?? "");
	const hi = Number(bitsMatch?.[1]);
	const lo = Number(bitsMatch?.[2] ?? bitsMatch?.[1]);
	const portName = (regName + "_" + fieldName).toUpperCase();

	if (
		seenPorts.has(portName) ||
		Object.keys(rawField).some(key => !VALID_FIELD_KEYS.has(key)) ||
		!bitsMatch ||
		hi >= width ||
		lo > hi
	) {
		throw Error(where + ": invalid field.");
	}

	const limit = 1n << BigInt(hi - lo + 1);
	const mask = (limit - 1n) << BigInt(lo);
	const reset = parseUnsignedInt(rawField.reset ?? "0", where);
	if ((usedBits.mask & mask) !== 0n || reset >= limit) {
		throw Error(where + ": field overlaps or reset exceeds width.");
	}

	usedBits.mask |= mask;
	seenPorts.add(portName);
	return { name: fieldName, hi, lo, reset, doc: rawField.doc ?? "" };
}

function validateRegister(
	rawReg: RawRegister,
	base: number,
	width: number,
	seenNames: Set<string>,
	seenOffsets: Set<number>,
	seenPorts: Set<string>,
): Register {
	const regName = requireIdentifier(rawReg.attrs.name ?? "", rawReg.attrs.name ?? "register");
	const offset = Number(parseUnsignedInt(rawReg.attrs.offset, regName));
	const access = rawReg.attrs.access ?? "";

	if (
		seenNames.has(regName.toUpperCase()) ||
		seenOffsets.has(offset) ||
		offset % (width / 8) !== 0 ||
		offset + base > 0xffffffff
	) {
		throw Error(regName + ": duplicate name or invalid/overlapping offset.");
	}
	if (!VALID_ACCESS_MODES.has(access)) {
		throw Error(regName + ": unknown access.");
	}
	if (!rawReg.fields.length) {
		throw Error(regName + ": missing fields.");
	}

	seenOffsets.add(offset);
	seenNames.add(regName.toUpperCase());
	const usedBits = { mask: 0n };
	const fields = rawReg.fields.map(rawField => validateField(rawField, regName, width, usedBits, seenPorts));
	return { name: regName, offset, access, fields };
}

/** Parse and validate a register-map YAML string into a typed Spec. */
export function parseSpec(text: string): Spec {
	const { top, rawRegisters } = parseYamlLines(text);
	const name = requireIdentifier(top.name ?? "", "Map");
	const width = Number(parseUnsignedInt(top.data_width, name));
	const base = Number(parseUnsignedInt(top.base, name));

	if (![32, 64].includes(width) || !Number.isSafeInteger(base) || base < 0 || base > 0xffffffff || base % (width / 8)) {
		throw Error(name + ": expected 32 or 64 data bits and an aligned 32-bit base.");
	}
	if (!rawRegisters.length) {
		throw Error(name + ": missing registers.");
	}

	const seenOffsets = new Set<number>();
	const seenNames = new Set<string>();
	const seenPorts = new Set<string>();
	const registers = rawRegisters.map(rawReg =>
		validateRegister(rawReg, base, width, seenNames, seenOffsets, seenPorts),
	);
	return { name, width, base, registers };
}
