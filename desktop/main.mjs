import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from "electron";
import { loadWindowState, saveWindowState } from "./window-state.mjs";
import { isAppPage, isSafeExternal } from "./links.mjs";
import { installCsp } from "./csp.mjs";
import { withIcarusOnPath } from "./icarus-path.mjs";
import { filterPreferences, isOwnedPreferenceKey, loadPreferences, savePreferences } from "./preferences.mjs";
import { claimInstance, loadAppPage } from "./startup.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoDir = path.resolve(__dirname, "..");

app.setName("Agent Bench");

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
			label: "File",
			submenu: [
				{
					label: "Open Folder…",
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
				{ role: "reload" },
				{ type: "separator" },
				{ role: "quit" },
			],
		},
		{
			label: "View",
			submenu: [
				{ role: "zoomIn" },
				{ role: "zoomOut" },
				{ role: "resetZoom" },
				{ type: "separator" },
				{ role: "togglefullscreen" },
				{ role: "toggleDevTools" },
			],
		},
		{
			label: "Help",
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
	const appEnv = withIcarusOnPath(process.env);
	const pathKey = Object.keys(appEnv).find((key) => key.toLowerCase() === "path") ?? "Path";
	if (appEnv[pathKey] !== process.env[pathKey]) process.env[pathKey] = appEnv[pathKey];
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
	await loadAppPage(mainWindow, serverHandle.url);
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
