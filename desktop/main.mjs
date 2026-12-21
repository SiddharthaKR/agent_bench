import path from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from "electron";
import { loadWindowState, saveWindowState } from "./window-state.mjs";
import { isAppPage, isSafeExternal } from "./links.mjs";
import { installCsp } from "./csp.mjs";
import { withBundledTools, withIcarusOnPath } from "./icarus-path.mjs";
import { filterPreferences, isOwnedPreferenceKey, loadPreferences, savePreferences } from "./preferences.mjs";
import { claimInstance, loadAppPage } from "./startup.mjs";
import { desktopLanguage, localizedAppUrl } from "./ui-language.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoDir = path.resolve(__dirname, "..");

const metadata = JSON.parse(readFileSync(path.join(app.getAppPath(), "package.json"), "utf8"));
const uiLanguage = desktopLanguage(process.argv, metadata);
app.setName(uiLanguage === "ja" || metadata.agentBenchUiLanguage === "ja" ? "Agent Bench Japanese" : "Agent Bench");

let serverHandle = null;
let mainWindow = null;
const primaryInstance = claimInstance(app, () => mainWindow);

app.on("child-process-gone", (_event, details) => {
	if (details.reason !== "clean-exit") console.error(`Electron ${details.name || details.type} exited: ${details.reason} (code ${details.exitCode}).`);
});

async function loadServerModules() {
	if (!app.isPackaged) {
		const { register } = await import("tsx/esm/api");
		register();
		const [{ appPaths }, { startServer }] = await Promise.all([
			import("../src/app-paths.ts"),
			import("../src/server/main.ts"),
		]);
		return { appPaths, startServer };
	}
	const { appPaths, startServer } = await import("./server-bundle.mjs");
	return { appPaths, startServer };
}

async function chooseFolder(win) {
	const result = await dialog.showOpenDialog(win ?? mainWindow, {
		properties: ["openDirectory"],
	});
	if (result.canceled || !result.filePaths.length) return null;
	return result.filePaths[0];
}

function buildMenu(win) {
	const template = [
		{
			label: uiLanguage === "ja" ? "ファイル" : "File",
			submenu: [
				{
					label: uiLanguage === "ja" ? "フォルダーを開く…" : "Open Folder…",
					accelerator: "CmdOrCtrl+O",
					click: async () => {
						const folder = await chooseFolder(win);
						if (folder && !win.isDestroyed()) {
							await win.webContents.executeJavaScript(
								`window.dispatchEvent(new CustomEvent("agent-bench:open-folder", { detail: ${JSON.stringify(folder)} }))`,
							);
						}
					},
				},
				{ role: "reload", label: uiLanguage === "ja" ? "再読み込み" : "Reload" },
				{ type: "separator" },
				{ role: "quit", label: uiLanguage === "ja" ? "終了" : "Quit" },
			],
		},
		{
			label: uiLanguage === "ja" ? "表示" : "View",
			submenu: [
				{ role: "zoomIn", label: uiLanguage === "ja" ? "拡大" : "Zoom In" },
				{ role: "zoomOut", label: uiLanguage === "ja" ? "縮小" : "Zoom Out" },
				{ role: "resetZoom", label: uiLanguage === "ja" ? "倍率をリセット" : "Actual Size" },
				{ type: "separator" },
				{ role: "togglefullscreen" },
				{ role: "toggleDevTools" },
			],
		},
		{
			label: uiLanguage === "ja" ? "ヘルプ" : "Help",
			submenu: [
				{
					label: "About",
					click: () => {
						dialog.showMessageBox(win, {
							type: "info",
							title: "About Agent Bench",
							message: "Agent Bench",
							detail: `Version ${app.getVersion()}`,
						});
					},
				},
			],
		},
	];
	Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.on("window-all-closed", () => {
	app.quit();
});

app.on("will-quit", (event) => {
	if (serverHandle) {
		event.preventDefault();
		const handle = serverHandle;
		serverHandle = null;
		void handle.close().finally(() => app.quit());
	}
});

if (primaryInstance) app.whenReady().then(async () => {
	// The bundled ripgrep and Verilator come last: a user's own installation stays first.
	const toolsDir = app.isPackaged ? path.join(process.resourcesPath, "tools") : path.join(repoDir, "vendor", "tools", process.platform);
	const appEnv = withBundledTools(withIcarusOnPath(process.env), toolsDir);
	const pathKey = Object.keys(appEnv).find((key) => key.toLowerCase() === "path") ?? "Path";
	if (appEnv[pathKey] !== process.env[pathKey]) process.env[pathKey] = appEnv[pathKey];
	if (appEnv.VERILATOR_ROOT && !process.env.VERILATOR_ROOT) process.env.VERILATOR_ROOT = appEnv.VERILATOR_ROOT;
	const { appPaths, startServer } = await loadServerModules();
	const userDataDir = app.getPath("userData");
	const paths = appPaths({
		packaged: app.isPackaged,
		resourcesDir: process.resourcesPath,
		userDataDir,
		repoDir,
	});
	// The server bundle lives inside app.asar, while the shipped error library is
	// an extra resource beside it. Point the shared library loader at that copy.
	if (app.isPackaged) process.env.AGENT_BENCH_LIBRARY_DIR = path.join(process.resourcesPath, "library", "errors");
	const defaultFolder = app.isPackaged ? app.getPath("home") : repoDir;
	serverHandle = await startServer({
		root: paths.root,
		dataDir: paths.dataDir,
		port: 0,
		host: "127.0.0.1",
		folder: defaultFolder,
	});

	const stateFile = path.join(userDataDir, "window-state.json");
	const preferencesFile = path.join(userDataDir, "preferences.json");
	const state = loadWindowState(stateFile);
	const folderName = path.basename(defaultFolder) || defaultFolder;

	mainWindow = new BrowserWindow({
		...state,
		title: `Agent Bench — ${folderName}`,
		icon: path.join(__dirname, "icon.png"),
		webPreferences: {
			preload: path.join(__dirname, "preload.cjs"),
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true,
		},
	});
	if (state.isMaximized) mainWindow.maximize();

	const persistBounds = () => {
		if (!mainWindow || mainWindow.isDestroyed()) return;
		const isMaximized = mainWindow.isMaximized();
		const bounds = isMaximized ? mainWindow.getNormalBounds() : mainWindow.getBounds();
		saveWindowState(stateFile, { ...bounds, isMaximized });
	};
	mainWindow.on("close", persistBounds);

	const serverOrigin = new URL(serverHandle.url).origin;
	installCsp(mainWindow.webContents.session, serverOrigin);
	let preferencesDelivered = false;
	const isTrustedAppFrame = (event) => event.sender === mainWindow?.webContents
		&& event.senderFrame === event.sender.mainFrame
		&& isAppPage(event.senderFrame.url, serverOrigin);
	ipcMain.on("agent-bench:restore-preferences", (event, currentKeys) => {
		if (!isTrustedAppFrame(event)) {
			event.returnValue = JSON.stringify({ keys: [], values: {} });
			return;
		}
		if (preferencesDelivered) {
			event.returnValue = JSON.stringify({ keys: [], values: {} });
			return;
		}
		preferencesDelivered = true;
		event.returnValue = JSON.stringify({
			keys: Array.isArray(currentKeys) ? currentKeys.filter(isOwnedPreferenceKey) : [],
			values: loadPreferences(preferencesFile),
		});
	});
	ipcMain.on("agent-bench:save-preferences", (event, rawSnapshot) => {
		if (!isTrustedAppFrame(event)) {
			event.returnValue = false;
			return;
		}
		try {
			const snapshot = typeof rawSnapshot === "string" ? JSON.parse(rawSnapshot) : rawSnapshot;
			savePreferences(preferencesFile, filterPreferences(snapshot));
			event.returnValue = true;
		} catch {
			event.returnValue = false;
		}
	});
	mainWindow.webContents.setWindowOpenHandler(({ url }) => {
		if (!isAppPage(url, serverOrigin) && isSafeExternal(url)) void shell.openExternal(url);
		return { action: "deny" };
	});
	mainWindow.webContents.on("will-navigate", (event, url) => {
		if (isAppPage(url, serverOrigin)) return;
		event.preventDefault();
		if (isSafeExternal(url)) void shell.openExternal(url);
	});

	ipcMain.handle("agent-bench:choose-folder", () => chooseFolder(mainWindow));
	buildMenu(mainWindow);
	await loadAppPage(mainWindow, localizedAppUrl(serverHandle.url, uiLanguage));
}).catch(async (error) => {
	console.error(error);
	try {
		if (serverHandle) {
			const handle = serverHandle;
			serverHandle = null;
			await handle.close();
		}
	} finally {
		app.exit(1);
	}
});
