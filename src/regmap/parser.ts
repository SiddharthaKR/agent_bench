export interface Field { name: string; hi: number; lo: number; reset: bigint; doc: string }
export interface Register { name: string; offset: number; access: string; fields: Field[] }
export interface Spec { name: string; width: number; base: number; registers: Register[] }

function entries(input: string, where: string) {
	const pairs: Record<string, string> = Object.create(null);
	const part = /\s*(\w+)\s*:\s*("(?:[^"\\]|\\.)*"|[^,{}"]+?)\s*(,|$)/gy;
	let at = 0;
	while (at < input.length) {
		part.lastIndex = at; const m = part.exec(input);
		if (!m || Object.hasOwn(pairs, m[1]!)) throw Error(where + ": invalid or duplicate key.");
		pairs[m[1]!] = m[2]!.startsWith('"') ? JSON.parse(m[2]!) : m[2]!.trim();
		at = part.lastIndex;
	}
	return pairs;
}
function identifier(name: string, where: string) {
	if (!/^[A-Za-z_]\w*$/.test(name) || !name) throw Error(where + ": invalid identifier.");
	return name;
}
function integer(raw: string | undefined, where: string) {
	if (!raw || !/^(0x[0-9a-f]+|\d+)$/i.test(raw)) throw Error(where + ": expected an unsigned integer.");
	return BigInt(raw);
}
export function parseSpec(text: string): Spec {
	const top: Record<string, string> = Object.create(null);
	const regs: { attrs: Record<string, string>; fields: Record<string, string>[] }[] = [];
	let registers = false, fields = false;
	for (const [i, raw] of text.split(/\r?\n/).entries()) {
		const line = raw.replace(/"(?:[^"\\]|\\.)*"|#.*/g, s => s.startsWith("#") ? "" : s).trimEnd();
		if (!line.trim()) continue;
		const where = "Line " + (i + 1);
		if (line === "registers:" && !registers) { registers = true; continue; }
		const m = /^( *)(- )?(\w+):\s*(.+)$/.exec(line);
		const last = regs.at(-1);
		if (!registers && m && !m[1] && !m[2] && ["name", "base", "data_width"].includes(m[3]!)) {
			if (Object.hasOwn(top, m[3]!)) throw Error(where + ": duplicate key."); top[m[3]!] = m[4]!;
		} else if (registers && m && m[1]?.length === 2 && m[2] && m[3] === "name") {
			regs.push({ attrs: { name: m[4]! }, fields: [] }); fields = false;
		} else if (last && line === "    fields:" && !fields) fields = true;
		else if (last && !fields && m && m[1]?.length === 4 && !m[2] && ["offset", "access"].includes(m[3]!) && !Object.hasOwn(last.attrs, m[3]!)) last.attrs[m[3]!] = m[4]!;
		else if (last && fields && /^      - \{.*\}$/.test(line)) last.fields.push(entries(line.slice(line.indexOf("{") + 1, -1), where));
		else throw Error(where + " (" + (last?.attrs.name ?? "map") + "): unsupported register map syntax.");
	}
	const name = identifier(top.name ?? "", "Map"), width = Number(integer(top.data_width, name)), base = Number(integer(top.base, name));
	if (![32, 64].includes(width) || !Number.isSafeInteger(base) || base < 0 || base > 0xffffffff || base % (width / 8)) throw Error(name + ": expected 32 or 64 data bits and an aligned 32-bit base.");
	if (!regs.length) throw Error(name + ": missing registers.");
	const offsets = new Set<number>(), names = new Set<string>(), ports = new Set<string>();
	return {
		name, width, base, registers: regs.map(({ attrs, fields }) => {
			const reg = identifier(attrs.name ?? "", attrs.name ?? "register");
			const offset = Number(integer(attrs.offset, reg)), access = attrs.access ?? "";
			if (names.has(reg.toUpperCase()) || offsets.has(offset) || offset % (width / 8) || offset + base > 0xffffffff) throw Error(reg + ": duplicate name or invalid/overlapping offset.");
			if (!["rw", "ro", "wo", "rw1c"].includes(access)) throw Error(reg + ": unknown access.");
			if (!fields.length) throw Error(reg + ": missing fields.");
			offsets.add(offset); names.add(reg.toUpperCase()); let used = 0n;
			return {
				name: reg, offset, access, fields: fields.map(f => {
					const where = reg + "." + (f.name ?? "?"), field = identifier(f.name ?? "", where);
					const bits = /^(\d+)(?::(\d+))?$/.exec(f.bits ?? "");
					const hi = Number(bits?.[1]), lo = Number(bits?.[2] ?? bits?.[1]);
					const port = (reg + "_" + field).toUpperCase();
					if (ports.has(port) || Object.keys(f).some(k => !["name", "bits", "reset", "doc"].includes(k)) || !bits || hi >= width || lo > hi) throw Error(where + ": invalid field.");
					const limit = 1n << BigInt(hi - lo + 1), mask = (limit - 1n) << BigInt(lo), reset = integer(f.reset ?? "0", where);
					if (used & mask || reset >= limit) throw Error(where + ": field overlaps or reset exceeds width.");
					used |= mask; ports.add(port); return { name: field, hi, lo, reset, doc: f.doc ?? "" };
				})
			};
		})
	};
}

