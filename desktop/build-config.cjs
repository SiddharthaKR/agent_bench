// electron-builder settings for `npm run desktop:dist` (the preview installer).
// Starts from package.json "build" and changes two things:
//  - The Windows preview ships desktop/preview-config.json (one loopback model server) as config.json,
//    not the development config.json with internal endpoints. Users override it with
//    config.local.json in the user data folder, as before. Linux builds (scripts/linux/build-desktop.sh,
//    used to deploy to the team's server hosts) keep config.json unchanged.
//  - node-pty ships win32-x64 prebuilds, so Windows skips the native rebuild that needs Visual Studio.
//    Linux still rebuilds. (A beforeBuild hook returning false would also drop node_modules from the
//    package, so the rebuild is switched off through npmRebuild instead.)
const pkg = require("../package.json");

function createConfig(platform = process.platform) {
	const windows = platform === "win32";
	return {
		...pkg.build,
		npmRebuild: !windows,
		files: [...pkg.build.files, "!desktop/preview-config.json", "!desktop/build-config.cjs"],
		extraResources: windows
			? [...pkg.build.extraResources.filter((item) => item.to !== "config.json"), { from: "desktop/preview-config.json", to: "config.json" }]
			: pkg.build.extraResources,
	};
}

module.exports = { createConfig };
