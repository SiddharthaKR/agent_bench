#!/usr/bin/env node
// Fetch the optional tools the desktop app bundles into vendor/tools/<platform>/ (ignored by git):
// ripgrep (Windows and Linux) and Verilator (Linux; there is no official Windows build).
// Every download is pinned by URL and SHA-256 and checked before use. A user's own installation
// on PATH still wins at run time; the bundled copy is only the fallback (desktop/icarus-path.mjs).
// So a tool that cannot be fetched never stops the build: it is left out and listed in <out>.missing.txt.
// Usage: node scripts/fetch-tools.mjs [win32|linux]   (default: this platform)
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const TOOLS = {
	win32: [
		{
			name: "ripgrep", version: "14.1.1", license: "MIT OR Unlicense",
			url: "https://github.com/BurntSushi/ripgrep/releases/download/14.1.1/ripgrep-14.1.1-x86_64-pc-windows-msvc.zip",
			sha256: "d0f534024c42afd6cb4d38907c25cd2b249b79bbe6cc1dbee8e3e37c2b6e25a1",
			files: { "rg.exe": "bin/rg.exe" }, licenses: ["COPYING", "LICENSE-MIT", "UNLICENSE"],
		},
	],
	linux: [
		{
			name: "ripgrep", version: "14.1.1", license: "MIT OR Unlicense",
			url: "https://github.com/BurntSushi/ripgrep/releases/download/14.1.1/ripgrep-14.1.1-x86_64-unknown-linux-musl.tar.gz",
			sha256: "4cf9f2741e6c465ffdb7c26f38056a59e2a2544b51f7cc128ef28337eeae4d8e",
			files: { "rg": "bin/rg" }, licenses: ["COPYING", "LICENSE-MIT", "UNLICENSE"],
		},
		{
			// Ubuntu 22.04's package: needs only glibc >= 2.29 and perl, so it runs on older server distributions too.
			name: "verilator", version: "4.038", license: "LGPL-3.0-only OR Artistic-2.0",
			url: "http://archive.ubuntu.com/ubuntu/pool/universe/v/verilator/verilator_4.038-1_amd64.deb",
			sha256: "3ed130509d5493a3c95e7be97a00cfed7457b2aeb9c11eed96ea3a802c310836",
			deb: true, licenses: ["usr/share/doc/verilator/copyright"],
			source: "https://github.com/verilator/verilator/tree/v4.038",
		},
	],
};

function run(program, args, cwd) {
	const result = spawnSync(program, args, { cwd, encoding: "utf8" });
	if (result.error || result.status !== 0) throw new Error(`${program} ${args.join(" ")} failed: ${result.error?.message ?? result.stderr}`);
}

/** Node's fetch ignores https_proxy and the system's certificates; curl uses both, so it is tried when fetch fails. */
async function fetchBytes(tool, file) {
	let reason;
	try {
		const response = await fetch(tool.url);
		if (response.ok) return Buffer.from(await response.arrayBuffer());
		reason = `HTTP ${response.status}`;
	} catch (error) {
		reason = error.cause?.message || error.cause?.code || error.message;
	}
	console.log(`Node could not download it (${reason}); trying curl...`);
	const curl = spawnSync("curl", ["-fsSL", "--retry", "2", "--connect-timeout", "20", "-o", file, tool.url], { encoding: "utf8", windowsHide: true });
	if (!curl.error && curl.status === 0) return readFileSync(file);
	throw new Error([
		`${tool.name}: could not download ${tool.url}`,
		`  Node: ${reason}`,
		`  curl: ${curl.error?.message ?? (curl.stderr.trim() || `exit ${curl.status}`)}`,
		"Behind a proxy, set https_proxy and http_proxy, then build again.",
	].join("\n"));
}

export async function download(tool, dir) {
	const file = path.join(dir, path.basename(new URL(tool.url).pathname));
	const bytes = await fetchBytes(tool, file);
	const digest = createHash("sha256").update(bytes).digest("hex");
	if (digest !== tool.sha256) throw new Error(`${tool.name}: SHA-256 ${digest} does not match the pinned ${tool.sha256}; nothing was installed`);
	writeFileSync(file, bytes);
	return file;
}

/** The single top-level folder of an extracted archive, or the folder itself. */
function inner(dir) {
	const entries = readdirSync(dir, { withFileTypes: true });
	return entries.length === 1 && entries[0].isDirectory() ? path.join(dir, entries[0].name) : dir;
}

async function fetchTool(tool, out, work) {
	const archive = await download(tool, work);
	const extracted = path.join(work, tool.name);
	mkdirSync(extracted, { recursive: true });
	const licenses = path.join(out, "licenses", tool.name);
	mkdirSync(licenses, { recursive: true });
	if (tool.deb) {
		// dpkg-deb where available; otherwise ar + tar, which every Linux build host has.
		if (spawnSync("dpkg-deb", ["--version"]).status === 0) run("dpkg-deb", ["-x", archive, extracted]);
		else {
			run("ar", ["x", archive], work);
			const data = readdirSync(work).find((name) => name.startsWith("data.tar"));
			run("tar", ["-xf", path.join(work, data), "-C", extracted]);
		}
		// One self-contained root: VERILATOR_ROOT holds include/ and bin/ with the script and its binary.
		const root = path.join(out, "verilator");
		cpSync(path.join(extracted, "usr", "share", "verilator"), root, { recursive: true });
		mkdirSync(path.join(root, "bin"), { recursive: true });
		for (const exe of ["verilator", "verilator_bin"]) cpSync(path.join(extracted, "usr", "bin", exe), path.join(root, "bin", exe));
		for (const license of tool.licenses) cpSync(path.join(extracted, license), path.join(licenses, path.basename(license)));
	} else {
		// Windows 10+ tar.exe reads zip files too; Git Bash's GNU tar would read "C:" as a remote host.
		const tar = process.platform === "win32" ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";
		run(tar, ["-xf", archive, "-C", extracted]);
		const base = inner(extracted);
		for (const [from, to] of Object.entries(tool.files)) {
			mkdirSync(path.dirname(path.join(out, to)), { recursive: true });
			cpSync(path.join(base, from), path.join(out, to));
		}
		for (const license of tool.licenses) cpSync(path.join(base, license), path.join(licenses, license));
	}
}

export async function fetchTools(platform = process.platform, out = path.join(ROOT, "vendor", "tools", platform), tools = TOOLS[platform]) {
	if (!tools) throw new Error(`No bundled tools are defined for ${platform}.`);
	const manifest = path.join(out, "MANIFEST.json");
	const list = (some) => JSON.stringify(some.map(({ name, version, sha256 }) => ({ name, version, sha256 })), null, "\t");
	const note = `${out}.missing.txt`; // beside the folder, so it is not packed into the app
	rmSync(note, { force: true });
	if (existsSync(manifest) && readFileSync(manifest, "utf8") === list(tools)) {
		console.log(`Bundled tools for ${platform} are already in ${out}.`);
		return out;
	}
	rmSync(out, { recursive: true, force: true });
	mkdirSync(out, { recursive: true });
	const bundled = [];
	const missing = [];
	for (const tool of tools) {
		const work = mkdtempSync(path.join(tmpdir(), "agent-bench-tools-"));
		try {
			console.log(`Fetching ${tool.name} ${tool.version} for ${platform}...`);
			await fetchTool(tool, out, work);
			bundled.push(tool);
		} catch (error) {
			for (const part of [path.join("licenses", tool.name), tool.name, ...Object.values(tool.files ?? {})]) rmSync(path.join(out, part), { recursive: true, force: true });
			missing.push(`- ${tool.name} ${tool.version}\n  ${error.message.replaceAll("\n", "\n  ")}`);
			console.log(`${tool.name} is left out of this build; continuing.`);
		} finally {
			rmSync(work, { recursive: true, force: true });
		}
	}
	writeFileSync(path.join(out, "THIRD-PARTY.txt"), bundled.map((t) => `${t.name} ${t.version}\nLicense: ${t.license}\nFrom: ${t.url}\nSHA-256: ${t.sha256}${t.source ? `\nSource: ${t.source}` : ""}\nLicense texts: licenses/${t.name}/\n`).join("\n"));
	writeFileSync(manifest, list(bundled)); // a missing tool makes this differ from the full list, so the next build tries again
	if (missing.length) {
		const text = `WARNING: this build does not include these optional tools:\n${missing.join("\n")}\nThe app works without them and uses the ones installed on the computer it runs on.\n`;
		writeFileSync(note, text);
		console.log(`\n${text}`);
	} else console.log(`Bundled tools for ${platform} are in ${out}.`);
	return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const platform = process.argv[2] ?? process.platform;
	if (!TOOLS[platform]) {
		console.log(`No bundled tools for ${platform}; the app uses what is installed.`);
		process.exit(0);
	}
	fetchTools(platform).catch((error) => {
		console.error(error.message);
		process.exit(1);
	});
}
