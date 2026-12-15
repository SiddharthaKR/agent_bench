export interface LearnedSkillDraft {
	name: string;
	description: string;
	text: string;
}

export function hasRecoveredCheck(checks: readonly { passed: boolean; incomplete?: boolean }[]): boolean {
	let sawFailure = false;
	for (const check of checks) {
		if (check.incomplete) continue;
		if (!check.passed) sawFailure = true;
		else if (sawFailure) return true;
	}
	return false;
}

async function callJson<T>(url: string, body: unknown): Promise<T> {
	const response = await fetch(url, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
	const data = (await response.json().catch(() => ({}))) as { error?: string };
	if (!response.ok) throw new Error(data.error ?? `The server answered ${response.status}.`);
	return data as T;
}

export function proposeSessionSkill(sessionId: string, walkthroughId: string, turn: number): Promise<LearnedSkillDraft> {
	return callJson<LearnedSkillDraft>(`/api/sessions/${encodeURIComponent(sessionId)}/propose-skill`, { walkthroughId, turn });
}

export function saveSessionLearnedSkill(agentId: string, draft: LearnedSkillDraft): Promise<{ ok: true }> {
	return callJson<{ ok: true }>(`/api/agents/${encodeURIComponent(agentId)}/skills/learned`, draft);
}
