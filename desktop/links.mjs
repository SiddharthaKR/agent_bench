// Which links stay in the app window and which go to the system browser.

function parse(url) {
	try { return new URL(url); } catch { return null; }
}

/** True only for pages of the app's own server (same scheme, host and port). */
export function isAppPage(url, appOrigin) {
	return parse(url)?.origin === appOrigin;
}

/** True only for web links; file:, javascript: and other schemes could start local programs. */
export function isSafeExternal(url) {
	const parsed = parse(url);
	return parsed?.protocol === "http:" || parsed?.protocol === "https:";
}
