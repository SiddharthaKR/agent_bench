interface Element {
	name: string;
	text: string;
	attrs: Record<string, string>;
	children: Element[];
}

const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
function decode(text: string) {
	return text.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);/gi, (match, key: string) => {
		if (key[0] !== "#") return entities[key] ?? match;
		return String.fromCodePoint(key[1] === "x" ? parseInt(key.slice(2), 16) : Number(key.slice(1)));
	});
}

const local = (name: string) => name.slice(name.lastIndexOf(":") + 1);
const element = (name: string): Element => ({ name, text: "", attrs: {}, children: [] });

// Only retain the top-level sections needed by this query. Most catalog XML describes registers or files.
export function component(xml: string, sections: Set<string>) {
	const doc = element("");
	const stack = [doc];
	let skipped = 0;
	const tokens = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<(?:"[^"]*"|'[^']*'|[^'">])*>|[^<]+/g;
	for (const [token] of xml.matchAll(tokens)) {
		const parent = stack[stack.length - 1]!;
		if (token.startsWith("<![CDATA[")) {
			if (!skipped) parent.text += token.slice(9, -3);
		} else if (token.startsWith("<?") || token.startsWith("<!")) {
			continue;
		} else if (token.startsWith("</")) {
			if (skipped) skipped--;
			else stack.pop();
		} else if (token.startsWith("<")) {
			const name = local(/^<([^\s/>]+)/.exec(token)![1]!);
			const closed = token.endsWith("/>");
			if (skipped || (stack.length === 2 && !sections.has(name))) {
				if (!closed) skipped++;
				continue;
			}
			const node = element(name);
			for (const attr of token.matchAll(/([^\s=<>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
				node.attrs[local(attr[1]!)] = decode(attr[2] ?? attr[3]!);
			}
			parent.children.push(node);
			if (!closed) stack.push(node);
		} else if (!skipped && token.trim()) {
			parent.text += decode(token);
		}
	}
	if (stack.length !== 1 || doc.children[0]?.name !== "component") throw new Error("Invalid IP component");
	return doc.children[0];
}

export function children(node: Element | undefined, ...path: string[]): Element[] {
	let found = node ? [node] : [];
	for (const name of path) found = found.flatMap(e => e.children.filter(child => child.name === name));
	return found;
}

export const value = (node: Element | undefined, ...path: string[]) => children(node, ...path)[0]?.text.trim() ?? "";

export function condition(node: Element): string {
	if (node.name === "isEnabled") {
		const dep = (node.attrs.dependency || "").replace(/(?:\w+:)?decode\(id\('(?:MODELPARAM|PARAM)_VALUE\.(\w+)'\)\)/g, "$1")
			.replace(/id\('(?:MODELPARAM|PARAM)_VALUE\.(\w+)'\)/g, "$1").replace(/\s+/g, " ").trim();
		return dep.length > 120 ? dep.slice(0, 117) + "..." : dep;
	}
	for (const child of node.children) {
		const dep = condition(child);
		if (dep) return dep;
	}
	return "";
}
