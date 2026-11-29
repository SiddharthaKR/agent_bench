export function claimInstance(app, getWindow) {
	if (!app.requestSingleInstanceLock()) {
		app.quit();
		return false;
	}
	app.on("second-instance", () => {
		const window = getWindow();
		if (!window || window.isDestroyed()) return;
		if (window.isMinimized()) window.restore();
		window.show();
		window.focus();
	});
	return true;
}

/** Chromium restarts its network service after a crash; give that restart a bounded chance. */
export async function loadAppPage(window, url, {
	wait = (ms) => new Promise(resolve => setTimeout(resolve, ms)),
	log = console.warn,
} = {}) {
	for (let attempt = 1; attempt <= 3; attempt++) {
		if (window.isDestroyed()) return false;
		try {
			await window.loadURL(url);
			return true;
		} catch (error) {
			if (window.isDestroyed()) return false;
			const transient = [-2, -21, -102].includes(error?.errno)
				|| ["ERR_FAILED", "ERR_NETWORK_CHANGED", "ERR_CONNECTION_REFUSED"].includes(error?.code);
			if (!transient || attempt === 3) throw error;
			log(`The local app page could not load. Retrying (${attempt + 1}/3).`);
			await wait(500 * attempt);
		}
	}
	return false;
}
