// Content-Security-Policy for the app window: the page may only load from its own loopback server.
export const APP_CSP = [
	"default-src 'self'",
	"script-src 'self' 'wasm-unsafe-eval'",
	"style-src 'self' 'unsafe-inline'",
	"font-src 'self' data:",
	"img-src 'self' data: blob:",
	"connect-src 'self' ws://127.0.0.1:* ws://localhost:*",
	"worker-src 'self' blob:",
	"object-src 'none'",
	"base-uri 'self'",
].join("; ");

/** Adds the policy to responses served by the app's own origin. */
export function installCsp(session, appOrigin) {
	session.webRequest.onHeadersReceived((details, callback) => {
		const headers = { ...details.responseHeaders };
		if (new URL(details.url).origin === appOrigin) headers["Content-Security-Policy"] = [APP_CSP];
		callback({ responseHeaders: headers });
	});
}
