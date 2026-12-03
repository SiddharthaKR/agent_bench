import http from "node:http";
import https from "node:https";
import { Readable } from "node:stream";

/**
 * A minimal fetch for model calls. Node's global fetch gives up when a server sends no
 * response headers for 300 s, which happens whenever a busy local or shared server queues
 * the request. node:http has no such limit; the caller's AbortSignal (Stop, step budgets)
 * remains the only deadline.
 */
export function longFetch(input: string | URL | Request, init: RequestInit = {}): Promise<Response> {
	// Model calls pass a URL and init; a Request object is only accepted for fetch compatibility.
	if (input instanceof Request) return fetch(input, init);
	const url = new URL(String(input));
	const client = url.protocol === "https:" ? https : http;
	const headers: Record<string, string> = {};
	new Headers(init.headers).forEach((value, key) => { headers[key] = value; });
	const body = typeof init.body === "string" ? init.body : init.body == null ? undefined : String(init.body);
	if (body !== undefined && headers["content-length"] === undefined) headers["content-length"] = String(Buffer.byteLength(body));
	return new Promise<Response>((resolve, reject) => {
		const signal = init.signal ?? undefined;
		if (signal?.aborted) { reject(abortError()); return; }
		const request = client.request(url, { method: init.method ?? "GET", headers }, (res) => {
			const responseHeaders = new Headers();
			for (const [key, value] of Object.entries(res.headers)) {
				if (Array.isArray(value)) for (const v of value) responseHeaders.append(key, v);
				else if (value !== undefined) responseHeaders.set(key, value);
			}
			const status = res.statusCode ?? 0;
			const stream = status === 204 || status === 304 ? null : Readable.toWeb(res) as ReadableStream<Uint8Array>;
			resolve(new Response(stream, { status, statusText: res.statusMessage, headers: responseHeaders }));
		});
		const onAbort = () => { request.destroy(abortError()); };
		signal?.addEventListener("abort", onAbort, { once: true });
		request.on("error", (error) => { signal?.removeEventListener("abort", onAbort); reject(error); });
		request.on("close", () => signal?.removeEventListener("abort", onAbort));
		request.end(body);
	});
}

function abortError(): Error {
	const error = new Error("The operation was aborted.");
	error.name = "AbortError";
	return error;
}
