const { contextBridge, ipcRenderer } = require("electron");

// Restore once per Electron window. sessionStorage survives reload/navigation, so a
// later document load cannot replace newer local edits with an older disk snapshot.
try {
	const marker = `__agentBenchPreferencesRestored:${location.origin}`;
	if (sessionStorage.getItem(marker) !== "1") {
		const currentKeys = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index));
		const raw = ipcRenderer.sendSync("agent-bench:restore-preferences", currentKeys);
		const restored = JSON.parse(raw || "{}");
		for (const key of restored.keys || []) localStorage.removeItem(key);
		for (const [key, value] of Object.entries(restored.values || {})) localStorage.setItem(key, value);
		sessionStorage.setItem(marker, "1");
	}
} catch {
	// Storage may be disabled; the app remains usable for this visit.
}

window.addEventListener("beforeunload", () => {
	try {
		const snapshot = {};
		for (let index = 0; index < localStorage.length; index += 1) {
			const key = localStorage.key(index);
			if (key?.startsWith("ab.")) snapshot[key] = localStorage.getItem(key);
		}
		ipcRenderer.sendSync("agent-bench:save-preferences", JSON.stringify(snapshot));
	} catch {
		// A failed snapshot must not prevent closing or navigation.
	}
});

contextBridge.exposeInMainWorld("agentBench", {
	isApp: true,
	chooseFolder: () => ipcRenderer.invoke("agent-bench:choose-folder"),
});
