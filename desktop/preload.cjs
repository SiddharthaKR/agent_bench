const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("agentBench", {
	isApp: true,
	chooseFolder: () => ipcRenderer.invoke("agent-bench:choose-folder"),
});
