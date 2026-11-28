// Turns the repo map's flat list of paths into folders and subfolders for display.

export interface RepoEntry {
	path: string;
	summary: string;
}

export interface RepoNode {
	name: string;
	/** Full path with forward slashes (a folder's path has no trailing slash). */
	path: string;
	summary?: string;
	/** Present only on folders. */
	children?: RepoNode[];
	/** Files anywhere inside a folder. */
	fileCount: number;
}

export function buildRepoTree(entries: RepoEntry[]): RepoNode[] {
	const root: RepoNode = { name: "", path: "", children: [], fileCount: 0 };
	for (const entry of entries) {
		const parts = entry.path.replaceAll("\\", "/").split("/").filter(Boolean);
		let folder = root;
		parts.forEach((name, index) => {
			const path = parts.slice(0, index + 1).join("/");
			folder.fileCount += 1;
			if (index === parts.length - 1) {
				folder.children!.push({ name, path, summary: entry.summary, fileCount: 1 });
				return;
			}
			let next = folder.children!.find((child) => child.children && child.name === name);
			if (!next) {
				next = { name, path, children: [], fileCount: 0 };
				folder.children!.push(next);
			}
			folder = next;
		});
	}
	const sort = (nodes: RepoNode[]): RepoNode[] => {
		nodes.sort((a, b) => Number(!a.children) - Number(!b.children) || a.name.localeCompare(b.name));
		for (const node of nodes) if (node.children) sort(node.children);
		return nodes;
	};
	return sort(root.children!);
}
