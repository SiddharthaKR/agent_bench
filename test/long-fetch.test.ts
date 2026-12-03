import { afterEach, describe, expect, it } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { longFetch } from "../src/long-fetch.ts";

let server: http.Server | undefined;
afterEach(() => new Promise<void>((resolve) => { server?.close(() => resolve()); server?.closeAllConnections(); if (!server) resolve(); }));

async function listen(handler: http.RequestListener): Promise<string> {
	server = http.createServer(handler);
	await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
	return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
}

describe("longFetch", () => {
	it("posts a body and streams the response like fetch", async () => {
		const base = await listen((req, res) => {
			let body = "";
			req.on("data", (c) => { body += c; });
			req.on("end", () => {
				res.writeHead(200, { "content-type": "text/plain" });
				res.write(`got ${req.method} ${req.headers["content-type"]} `);
				setTimeout(() => res.end(body), 20);
			});
		});
		const response = await longFetch(`${base}/x`, { method: "POST", headers: { "content-type": "application/json" }, body: "{\"a\":1}" });
		expect(response.ok).toBe(true);
		expect(response.status).toBe(200);
		expect(await response.text()).toBe("got POST application/json {\"a\":1}");
	});

	it("waits for a slow server without a header timeout and reports HTTP errors", async () => {
		const base = await listen((_req, res) => { setTimeout(() => { res.writeHead(503); res.end("busy"); }, 300); });
		const response = await longFetch(`${base}/x`, { method: "POST", body: "" });
		expect(response.status).toBe(503);
		expect(await response.text()).toBe("busy");
	});

	it("aborts on the caller's signal", async () => {
		const base = await listen(() => { /* never answers */ });
		const controller = new AbortController();
		setTimeout(() => controller.abort(), 50);
		await expect(longFetch(`${base}/x`, { method: "POST", body: "", signal: controller.signal })).rejects.toThrow(/abort/i);
	});

	it("rejects with a connection error when nothing listens", async () => {
		await expect(longFetch("http://127.0.0.1:9/x", { method: "POST", body: "" })).rejects.toThrow(/ECONNREFUSED/);
	});
});
