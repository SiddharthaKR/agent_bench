import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "..");
const loopback = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/;

function files(dir, exts) {
	if (!existsSync(dir)) return [];
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) return files(full, exts);
		return exts.includes(path.extname(entry.name)) ? [full] : [];
	});
}

// Only the ways a page fetches something on its own: link/script/img/source tags, CSS url()/@import.
function loaders(text) {
	const found = [];
	for (const m of text.matchAll(/<(?:link|script|img|source|iframe)\b[^>]*?\b(?:href|src)=["'](https?:\/\/[^"']+)/gi)) found.push(m[1]);
	for (const m of text.matchAll(/@import\s+(?:url\()?["']?(https?:\/\/[^"')\s;]+)/gi)) found.push(m[1]);
	for (const m of text.matchAll(/url\(\s*["']?(https?:\/\/[^"')\s]+)/gi)) found.push(m[1]);
	return found;
}

describe("web UI makes no external requests on load", () => {
	const sources = [
		path.join(root, "web", "index.html"),
		...files(path.join(root, "web", "src"), [".css"]),
		...files(path.join(root, "web", "dist"), [".html", ".css"]),
	];
	it("index.html, CSS sources and the built output only load loopback or same-origin assets", () => {
		const bad = sources.flatMap((file) => loaders(readFileSync(file, "utf8")).filter((url) => !loopback.test(url)).map((url) => `${path.relative(root, file)}: ${url}`));
		expect(bad).toEqual([]);
	});
	it("the built JS has no font or CDN host", () => {
		const hosts = /fonts\.(googleapis|gstatic)\.com|cdn\.jsdelivr|unpkg\.com|cdnjs|google-analytics|googletagmanager/;
		const bad = files(path.join(root, "web", "dist"), [".js"]).filter((f) => hosts.test(readFileSync(f, "utf8")));
		expect(bad).toEqual([]);
	});
});
