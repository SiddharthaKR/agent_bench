// electron-builder settings for a desktop test build that includes the whole eval add-on (every Evals tab).
// Used by `npm run desktop:dist:evals` (bash scripts/linux/build-desktop.sh --with-evals).
// The normal build, for sharing, leaves all of this out.
//
// The server loads the add-on from one plain-JS bundle (desktop/build-server.mjs --evals). The other
// tabs (RTLLM, CVDP, Project tasks, Model and hardware) run TypeScript scripts with tsx, so this build
// also ships src/, the eval scripts, tsx and the runtime packages they import, beside app.asar in the
// same layout as the repo.
const { existsSync, readFileSync } = require("node:fs");
const path = require("node:path");
const pkg = require("../package.json");

const root = path.resolve(__dirname, "..");

/** node_modules folders (relative to node_modules/) of these packages and everything they need. */
function packageClosure(names) {
	const found = new Set();
	const queue = names.map((name) => ({ name, from: root }));
	while (queue.length) {
		const { name, from } = queue.shift();
		let dir = from;
		let pkgDir;
		for (;;) {
			const candidate = path.join(dir, "node_modules", name);
			if (existsSync(path.join(candidate, "package.json"))) { pkgDir = candidate; break; }
			if (dir === root) break;
			dir = path.dirname(dir);
		}
		if (!pkgDir) continue; // an optional dependency for another platform
		const relative = path.relative(path.join(root, "node_modules"), pkgDir).split(path.sep).join("/");
		if (found.has(relative)) continue;
		found.add(relative);
		const manifest = JSON.parse(readFileSync(path.join(pkgDir, "package.json"), "utf8"));
		for (const dep of Object.keys({ ...manifest.dependencies, ...manifest.optionalDependencies })) queue.push({ name: dep, from: pkgDir });
	}
	return [...found];
}

// node-pty is native and built for the app; the eval scripts do not use it.
const runtime = [...Object.keys(pkg.dependencies).filter((name) => name !== "node-pty"), "tsx"];
const datasets = ["verilog-eval", "rtllm", "cvdp"].filter((name) => existsSync(path.join(root, "external", name)));

module.exports = {
	...pkg.build,
	artifactName: "${productName}-evals-${version}.${ext}",
	extraResources: [
		...pkg.build.extraResources,
		// ripgrep, and Verilator on Linux, from scripts/fetch-tools.mjs (as in build-config.cjs).
		...(["win32", "linux"].includes(process.platform) ? [{ from: `vendor/tools/${process.platform}`, to: "tools" }] : []),
		// The add-on: plugin.bundle.mjs plus its workflows, tasks and scripts. plugin.ts is left out so the
		// server loads the bundle (the packaged app cannot import .ts itself).
		{ from: "examples/eval", to: "examples/eval", filter: ["**/*", "!plugin.ts", "!test/**", "!web/**", "!**/*.test.*"] },
		// What the eval scripts import, run with tsx: the app source and its runtime packages.
		{ from: "src", to: "src", filter: ["**/*", "!**/*.test.*"] },
		{ from: "node_modules", to: "node_modules", filter: packageClosure(runtime).map((dir) => `${dir}/**`) },
		// Marks the shipped .ts files as ES modules for tsx, as the repo's own package.json does.
		{ from: "desktop/evals-package.json", to: "package.json" },
		// Benchmark checkouts (gitignored; clone them into external/ first). Each tab reads its own here.
		...datasets.map((name) => ({ from: `external/${name}`, to: `external/${name}`, filter: ["**/*", "!.git/**"] })),
	],
};
