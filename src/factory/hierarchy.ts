/**
 * Hierarchy-aware target choice: resolve the instances reachable from a wrapper/top and offer the child
 * definitions a request describes. Pure and advisory: it offers choices, it never decides the cause or grants edit scope.
 */
export interface InstanceNode { path: string; name: string; module: string; file: string; parentModule: string; parentFile: string; params: Record<string, string> }
export interface ChildChoice { path: string; module: string; file: string; params: Record<string, string>; siblings: InstanceNode[]; sharedWith: string[] }
export interface TargetSelection { scope: "wrapper" | "child"; buildTop: string; path?: string; module: string; file: string; params: Record<string, string>; siblings: InstanceNode[] }
export type Mod = { name: string; file: string; instances: readonly { name: string; module: string; params?: Record<string, string> }[] };

const DEFAULT_DEPTH = 12;

/** Definitions by name; a name defined in more than one file is ambiguous and never resolved. */
function definitions(modules: readonly Mod[]): { defs: Map<string, Mod>; duplicates: Set<string> } {
	const defs = new Map<string, Mod>();
	const duplicates = new Set<string>();
	for (const m of modules) {
		if (defs.has(m.name)) duplicates.add(m.name);
		else defs.set(m.name, m);
	}
	for (const d of duplicates) defs.delete(d);
	return { defs, duplicates };
}

export function reachableInstances(modules: readonly Mod[], top: string, maxDepth = DEFAULT_DEPTH): { nodes: InstanceNode[]; unresolved: { path: string; module: string }[] } {
	const { defs } = definitions(modules);
	const nodes: InstanceNode[] = [];
	const unresolved: { path: string; module: string }[] = [];
	const walk = (parent: Mod, prefix: string, stack: string[], depth: number): void => {
		if (depth >= maxDepth) return;
		for (const inst of parent.instances) {
			const path = `${prefix}.${inst.name}`;
			const def = defs.get(inst.module);
			if (!def) { unresolved.push({ path, module: inst.module }); continue; }
			if (stack.includes(def.name)) continue;
			nodes.push({ path, name: inst.name, module: def.name, file: def.file, parentModule: parent.name, parentFile: parent.file, params: { ...(inst.params ?? {}) } });
			walk(def, path, [...stack, def.name], depth + 1);
		}
	};
	const root = defs.get(top);
	if (root) walk(root, top, [top], 0);
	return { nodes, unresolved };
}

function escape(name: string): string {
	return name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The same matching as the factory's module match: an exact name, or a name part of 3+ characters equal to a request word. */
function nameMatches(request: string, name: string, words: string[]): boolean {
	if (new RegExp(`(?:^|[^A-Za-z0-9_])${escape(name)}(?:$|[^A-Za-z0-9_])`, "i").test(request)) return true;
	return name.toLowerCase().split("_").some((part) => part.length >= 3 && words.includes(part));
}

function withSiblings(node: InstanceNode, nodes: InstanceNode[]): ChildChoice {
	const siblings = nodes.filter((n) => n.module === node.module && n.path !== node.path);
	return { path: node.path, module: node.module, file: node.file, params: node.params, siblings, sharedWith: siblings.map((s) => s.path) };
}

export function childCandidates(request: string, wrapper: string, modules: readonly Mod[]): ChildChoice[] {
	const { nodes } = reachableInstances(modules, wrapper);
	const words = [...new Set((request.match(/[A-Za-z][A-Za-z0-9_]{2,}/g) ?? []).map((w) => w.toLowerCase()))];
	return nodes
		.filter((n) => n.module !== wrapper && (nameMatches(request, n.module, words) || nameMatches(request, n.name, words)))
		.map((n) => withSiblings(n, nodes))
		.sort((a, b) => a.path.localeCompare(b.path));
}

export function resolveTargetChoice(choice: string, wrapper: string, modules: readonly Mod[]): { ok: true; selection: TargetSelection } | { ok: false; reason: string } {
	const { defs, duplicates } = definitions(modules);
	const wanted = choice.trim();
	const root = defs.get(wrapper);
	if (!root) return { ok: false, reason: duplicates.has(wrapper) ? `${wrapper} is defined in more than one file, so the target is ambiguous.` : `${wrapper} was not found in the project sources.` };
	if (wanted === wrapper) return { ok: true, selection: { scope: "wrapper", buildTop: wrapper, path: wrapper, module: root.name, file: root.file, params: {}, siblings: [] } };
	const { nodes, unresolved } = reachableInstances(modules, wrapper);
	const child = (node: InstanceNode): { ok: true; selection: TargetSelection } => ({ ok: true, selection: { scope: "child", buildTop: wrapper, path: node.path, module: node.module, file: node.file, params: node.params, siblings: withSiblings(node, nodes).siblings } });
	const byPath = nodes.find((n) => n.path === wanted);
	if (byPath) return child(byPath);
	const bad = unresolved.find((u) => u.path === wanted);
	if (bad) return { ok: false, reason: `${wanted} instantiates ${bad.module}, which has no definition in the project sources (generated, encrypted or external), or is defined more than once. It cannot be edited from here.` };
	if (wanted.startsWith(`${wrapper}.`)) return { ok: false, reason: `${wanted} no longer exists under ${wrapper}; the hierarchy changed or the path is wrong.` };
	const byModule = nodes.filter((n) => n.module === wanted);
	if (byModule.length === 1) return child(byModule[0]!);
	if (byModule.length > 1) {
		const same = byModule.every((n) => JSON.stringify(n.params) === JSON.stringify(byModule[0]!.params));
		if (same) return child(byModule[0]!);
		return { ok: false, reason: `${wanted} has ${byModule.length} instances with different parameters (${byModule.map((n) => n.path).join(", ")}). Choose one instance path.` };
	}
	return { ok: false, reason: `${wanted} is not ${wrapper} or an instance reachable from it.` };
}

export function hierarchyText(choice: ChildChoice, wrapper: string): string {
	const names = choice.path.split(".");
	if (names[0] === wrapper) names.shift();
	return `${[wrapper, ...names, choice.module].join(" → ")} (${choice.file})`;
}

/** A request that sets a parameter the wrapper overrides on that child (DEPTH to 32) stays with the parent. */
export function parameterOnlyRequest(request: string, choice: ChildChoice): boolean {
	if (!/\d/.test(request)) return false;
	return Object.keys(choice.params).some((p) => new RegExp(`(?:^|[^A-Za-z0-9_])${escape(p)}(?:$|[^A-Za-z0-9_])`, "i").test(request));
}
