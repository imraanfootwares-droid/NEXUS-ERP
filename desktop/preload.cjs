const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("nexusDesktop", {
  isDesktop: true,
  platform: process.platform,
  openDataFolder: () => ipcRenderer.invoke("app:open-data-folder"),
  chooseBackupFolder: () => ipcRenderer.invoke("app:choose-backup-folder"),
  openFolder: (folder) => ipcRenderer.invoke("app:open-folder", folder),
  sendBillOnWhatsApp: (bill) => ipcRenderer.invoke("whatsapp:send-bill", bill),
  updates: {
    getState: () => ipcRenderer.invoke("updater:get-state"),
    checkNow: () => ipcRenderer.invoke("updater:check"),
    downloadNow: () => ipcRenderer.invoke("updater:download"),
    installNow: () => ipcRenderer.invoke("updater:install"),
    onStateChange: (callback) => {
      const listener = (_event, state) => callback(state);
      ipcRenderer.on("updater:state", listener);
      return () => ipcRenderer.removeListener("updater:state", listener);
    },
  },
});
