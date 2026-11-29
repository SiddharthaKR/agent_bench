import fs from "node:fs";
import path from "node:path";

const fixedKeys = new Set([
	"ab.lab", "ab.view", "ab.agent", "ab.server", "ab.folder", "ab.tour",
	"ab.settings", "ab.theme",
]);
const panels = new Set([
	"folder", "commands", "search", "files", "changes", "repoMap", "terminal",
	"chat", "session", "figures", "status", "tree", "bottom",
]);

export function isOwnedPreferenceKey(key) {
	if (typeof key !== "string") return false;
	if (fixedKeys.has(key)) return true;
	for (const group of ["open", "fold"]) {
		const prefix = `ab.${group}.`;
		if (key.startsWith(prefix) && panels.has(key.slice(prefix.length))) return true;
	}
	if (key.startsWith("ab.panel.") && panels.has(key.slice("ab.panel.".length))) return true;
	return ["ab.workflow.", "ab.session.", "ab.pty.layout."].some((prefix) => key.startsWith(prefix) && key.length > prefix.length);
}

export function filterPreferences(value) {
	if (!value || typeof value !== "object" || Array.isArray(value)) return {};
	return Object.fromEntries(Object.entries(value).filter(([key, item]) => isOwnedPreferenceKey(key) && typeof item === "string"));
}

export function loadPreferences(file) {
	try {
		return filterPreferences(JSON.parse(fs.readFileSync(file, "utf8")));
	} catch {
		return {};
	}
}

export function savePreferences(file, value) {
	const snapshot = filterPreferences(value);
	const temporary = `${file}.${process.pid}.tmp`;
	try {
		fs.writeFileSync(temporary, JSON.stringify(snapshot), "utf8");
		fs.renameSync(temporary, file);
	} finally {
		try { fs.rmSync(temporary, { force: true }); } catch { /* Best effort cleanup. */ }
	}
}

export function replaceOwnedStorage(storage, currentOwnedKeys, snapshot) {
	for (const key of new Set(currentOwnedKeys.filter(isOwnedPreferenceKey))) storage.removeItem(key);
	for (const [key, value] of Object.entries(filterPreferences(snapshot))) storage.setItem(key, value);
}
