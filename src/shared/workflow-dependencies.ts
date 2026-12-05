export function dependencyIssues(steps: readonly { id: string; dependsOn?: string[] }[]) {
	const dependencies = new Map(steps.map(step => [step.id, step.dependsOn ?? []]));
	const issues: { stepId: string; message: string }[] = [];
	const visiting = new Set<string>();
	const visited = new Set<string>();
	function visit(id: string) {
		if (visited.has(id)) return;
		visiting.add(id);
		for (const dep of dependencies.get(id) ?? []) {
			if (!dependencies.has(dep)) issues.push({ stepId: id, message: `Step "${id}" depends on missing step "${dep}".` });
			else if (visiting.has(dep)) issues.push({ stepId: id, message: `Dependency cycle: ${[...visiting, dep].join(" → ")}.` });
			else visit(dep);
		}
		visiting.delete(id);
		visited.add(id);
	}
	for (const { id } of steps) visit(id);
	return issues;
}
