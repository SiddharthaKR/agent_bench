import { blank } from "../tools/hdl_check.ts";

export interface ModuleShape { params: Set<string>; ports: Map<string, string>; instances: Set<string> }

export const NOT_INSTANCE_TYPES = new Set(("module endmodule macromodule input output inout wire reg logic bit byte int integer shortint longint real time realtime signed unsigned var supply0 supply1 tri tri0 tri1 triand trior wand wor trireg uwire " +
	"always always_ff always_comb always_latch initial final assign deassign force release begin end fork join join_any join_none if else for foreach while do repeat forever case casex casez endcase default " +
	"generate endgenerate genvar function endfunction task endtask return automatic static parameter localparam defparam typedef enum struct union packed import export interface endinterface modport package endpackage " +
	"program endprogram assert assume cover property sequence disable wait posedge negedge edge or and not nand nor xor xnor buf bufif0 bufif1 notif0 notif1 nmos pmos cmos tran pullup pulldown specify endspecify unique priority soft").split(" "));

/** Module and primitive types instantiated in a module body. Lexical: `TYPE [#(...)] name [range] (`, keywords excluded. */
export function instanceTypes(body: string): Set<string> {
	const types = new Set<string>();
	const pattern = /(?<![\w$.`])([A-Za-z_]\w*)(?![\w$])\s*(?:#\s*\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)\s*)?([A-Za-z_]\w*)\s*(?:\[[^\]]*\]\s*)?\(/g;
	for (const m of body.matchAll(pattern)) if (!NOT_INSTANCE_TYPES.has(m[1]!) && !NOT_INSTANCE_TYPES.has(m[2]!)) types.add(m[1]!);
	return types;
}

export function balanced(text: string, open: number): number {
	let depth = 0;
	for (let i = open; i < text.length; i++) {
		if (text[i] === "(") depth++;
		else if (text[i] === ")" && --depth === 0) return i;
	}
	return text.length;
}

export function splitTop(text: string): string[] {
	const parts: string[] = [];
	let depth = 0, start = 0;
	for (let i = 0; i < text.length; i++) {
		if ("([{".includes(text[i]!)) depth++;
		else if (")]}".includes(text[i]!)) depth--;
		else if (text[i] === "," && depth === 0) { parts.push(text.slice(start, i)); start = i + 1; }
	}
	parts.push(text.slice(start));
	return parts.map(p => p.trim()).filter(Boolean);
}

export const lastWord = (text: string) => /([A-Za-z_$][\w$]*)\s*$/.exec(text.replace(/\[[^\]]*\]/g, " "))?.[1];

/** Declared ports (direction and packed width) and parameter names of every module in the text. A lexical read, not a parser. */
export function shapes(source: string): Map<string, ModuleShape> {
	const text = blank(source);
	const result = new Map<string, ModuleShape>();
	for (const head of text.matchAll(/\bmodule\s+(?:automatic\s+|static\s+)?([A-Za-z_$][\w$]*)/g)) {
		let at = head.index! + head[0].length;
		const shape: ModuleShape = { params: new Set(), ports: new Map(), instances: new Set() };
		const skip = () => { while (/\s/.test(text[at] ?? "")) at++; };
		skip();
		if (text[at] === "#") {
			at++; skip();
			if (text[at] === "(") {
				const close = balanced(text, at);
				for (const item of splitTop(text.slice(at + 1, close))) {
					const name = lastWord(item.split("=")[0]!);
					if (name) shape.params.add(name);
				}
				at = close + 1;
			}
		}
		skip();
		const headerPorts: string[] = [];
		if (text[at] === "(") {
			const close = balanced(text, at);
			headerPorts.push(...splitTop(text.slice(at + 1, close)));
			at = close + 1;
		}
		const end = text.indexOf("endmodule", at);
		const body = text.slice(at, end < 0 ? text.length : end);
		shape.instances = instanceTypes(body);
		let dir = "";
		const declare = (decl: string, direction: string) => {
			const width = (/\[[^\]]*\]/.exec(decl)?.[0] ?? "").replace(/\s+/g, "");
			const name = lastWord(decl.split("=")[0]!.replace(/\[[^\]]*\]\s*$/, ""));
			if (name) shape.ports.set(name, `${direction}${width ? " " + width : ""}`);
		};
		if (headerPorts.some(p => /\b(?:input|output|inout)\b/.test(p))) {
			for (const item of headerPorts) {
				dir = /\b(input|output|inout)\b/.exec(item)?.[1] ?? dir;
				declare(item, dir);
			}
		} else {
			for (const item of headerPorts) { const name = lastWord(item); if (name) shape.ports.set(name, ""); }
			for (const decl of body.matchAll(/\b(input|output|inout)\b([^;]*);/g)) {
				const width = /\[[^\]]*\]/.exec(decl[2]!)?.[0] ?? "";
				for (const part of splitTop(decl[2]!.replace(width, " "))) {
					const name = lastWord(part);
					if (name && shape.ports.has(name)) shape.ports.set(name, `${decl[1]}${width ? " " + width.replace(/\s+/g, "") : ""}`);
				}
			}
		}
		result.set(head[1]!, shape);
	}
	return result;
}
