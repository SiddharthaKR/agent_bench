// electron-builder settings for `npm run desktop:dist`. Starts from package.json "build".
// Every platform ships the repository config.json (the team's model servers); users override it
// with config.local.json in the user data folder.
// node-pty ships win32-x64 prebuilds, so Windows skips the native rebuild that needs Visual Studio.
// Linux still rebuilds. (A beforeBuild hook returning false would also drop node_modules from the
// package, so the rebuild is switched off through npmRebuild instead.)
// The Linux .deb needs a maintainer and a homepage. The defaults are generic placeholders; the server
// owner sets their own at build time with AGENT_BENCH_DEB_MAINTAINER ("Name <email>") and
// AGENT_BENCH_HOMEPAGE.
const pkg = require("../package.json");

function createConfig(platform = process.platform) {
	const japanese = process.env.AGENT_BENCH_UI_LANGUAGE === "ja";
	return {
		...pkg.build,
		...(japanese ? { appId: "local.agentbench.japanese", productName: "Agent Bench Japanese", artifactName: "Agent-Bench-Japanese-${version}-${arch}.${ext}", directories: { ...pkg.build.directories, output: "dist-desktop-ja" } } : {}),
		npmRebuild: platform !== "win32",
		files: [...pkg.build.files, "!desktop/build-config.cjs"],
		extraMetadata: { homepage: process.env.AGENT_BENCH_HOMEPAGE || "http://localhost", ...(japanese ? { name: "agent-bench-ja", version: process.env.AGENT_BENCH_BUILD_VERSION || `${pkg.version}-ja.1`, agentBenchUiLanguage: "ja" } : {}) },
		linux: {
			...pkg.build.linux,
			maintainer: process.env.AGENT_BENCH_DEB_MAINTAINER || "Agent Bench <agent-bench@localhost>",
		},
	};
}

module.exports = { createConfig };
