import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

await build({
	stdin: {
		contents: `export { appPaths } from "./src/app-paths.ts";\nexport { startServer } from "./src/server/main.ts";\n`,
		resolveDir: root,
		loader: "ts",
	},
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	packages: "external",
	external: ["node-pty"],
	outfile: path.join(root, "desktop", "server-bundle.mjs"),
});

// --evals: also bundle the eval add-on (examples/eval) into one plain-JS file, for a test build of the
// app. The packaged app cannot import .ts, so the server loads this bundle when plugin.ts is absent.
if (process.argv.includes("--evals")) {
	const evalDir = path.join(root, "examples", "eval");
	const outfile = path.join(evalDir, "plugin.bundle.mjs");
	// Each eval file finds its data (workflows, tasks, scripts, the dataset) from its own import.meta.url.
	// In one bundle they would all share the bundle's URL, so point each back at its original place.
	// The shipped folder keeps the repo layout, so these relative URLs hold in the packaged app.
	const keepFileUrls = {
		name: "keep-file-urls",
		setup(builder) {
			builder.onLoad({ filter: /[\\/]examples[\\/]eval[\\/].*\.(ts|mjs)$/ }, async (args) => {
				const source = await readFile(args.path, "utf8");
				if (!source.includes("import.meta.url")) return undefined;
				const relative = path.relative(path.dirname(outfile), args.path).split(path.sep).join("/");
				const own = `new URL(${JSON.stringify(relative)}, import.meta.url).href`;
				return { contents: source.replaceAll("import.meta.url", own), loader: args.path.endsWith(".ts") ? "ts" : "js", resolveDir: path.dirname(args.path) };
			});
		},
	};
	await build({
		entryPoints: [path.join(evalDir, "plugin.ts")],
		bundle: true,
		platform: "node",
		format: "esm",
		target: "node22",
		// Bundle npm packages too: the shipped add-on sits outside app.asar, where node_modules is not found.
		external: ["node-pty", "electron"],
		banner: { js: `import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);` },
		plugins: [keepFileUrls],
		outfile,
	});
	console.log(`Eval add-on bundled: ${pathToFileURL(outfile).href}`);
}
