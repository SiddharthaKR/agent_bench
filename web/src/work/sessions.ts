export interface SessionInfo {
	id: string;
	title: string;
	agent: string;
	server: string;
	askFirst: boolean;
}

export async function sessionRequest<T>(url: string, method = "GET", title?: string): Promise<T> {
	const response = await fetch("/api/sessions" + url, {
		method,
		headers: title === undefined ? undefined : { "content-type": "application/json" },
		body: title === undefined ? undefined : JSON.stringify({ title }),
	});
	const data = await response.json();
	if (!response.ok) throw new Error(data.error ?? "Session request failed.");
	return data as T;
}

export function lastSession(folder: string, id?: string) {
	try {
		const key = "ab.session." + folder;
		if (id !== undefined) localStorage.setItem(key, id);
		return localStorage.getItem(key);
	} catch { return null; }
}

export async function compactSession(id: string): Promise<{ ok: true }> {
	return sessionRequest<{ ok: true }>(`/${encodeURIComponent(id)}/compact`, "POST");
}
