import path from "node:path";
import { fileURLToPath } from "node:url";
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
