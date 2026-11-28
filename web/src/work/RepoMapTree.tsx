import { useState } from "react";
import { buildRepoTree, type RepoEntry, type RepoNode } from "./repo-map-tree.ts";

/** The repo map as expandable folders. Top-level folders start open; click a file to open it. */
export function RepoMapTree({ entries, open }: { entries: RepoEntry[]; open: (path: string) => void }) {
	const [toggled, setToggled] = useState<Record<string, boolean>>({});
	const render = (nodes: RepoNode[], depth: number) => nodes.map((node) => {
		const indent = { paddingLeft: 4 + depth * 14 };
		if (!node.children) {
			return <button key={node.path} type="button" className="btn btn-ghost work-repo-map-row" style={indent} title={node.summary || node.path} onClick={() => open(node.path)}>
				<span className="work-repo-map-path">{node.name}</span>
				{node.summary && <span className="muted work-repo-map-summary">{node.summary}</span>}
			</button>;
		}
		const expanded = toggled[node.path] ?? depth === 0;
		return <div key={node.path} role="group">
			<button type="button" className="btn btn-ghost work-repo-map-row work-repo-map-folder" style={indent} aria-expanded={expanded}
				onClick={() => setToggled({ ...toggled, [node.path]: !expanded })}>
				<span className="work-repo-map-path"><span aria-hidden="true">{expanded ? "▾ " : "▸ "}</span>{node.name}/ <span className="muted">({node.fileCount})</span></span>
			</button>
			{expanded && render(node.children, depth + 1)}
		</div>;
	});
	return <>{render(buildRepoTree(entries), 0)}</>;
}
