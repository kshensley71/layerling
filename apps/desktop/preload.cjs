"use strict";

const { contextBridge, ipcRenderer } = require("electron");

function abortError() {
  return new DOMException("The user aborted a request.", "AbortError");
}

function createDesktopFileHandle(entry) {
  const filePath = entry.path;
  const fileName = entry.name;

  return {
    get name() {
      return fileName;
    },
    __desktopPath: filePath,
    async getFile() {
      const data = await ipcRenderer.invoke("desktop:read-file", filePath);
      const bytes = data.bytes instanceof Uint8Array ? data.bytes : new Uint8Array(data.bytes);
      return new File([bytes], data.name || fileName, { lastModified: data.lastModified });
    },
    async createWritable() {
      const chunks = [];
      let closed = false;
      let aborted = false;
      return {
        async write(chunk) {
          if (closed || aborted) throw new Error("Writable stream is already closed");
          if (chunk instanceof Blob) {
            chunks.push(new Uint8Array(await chunk.arrayBuffer()));
          } else if (chunk instanceof ArrayBuffer) {
            chunks.push(new Uint8Array(chunk));
          } else if (ArrayBuffer.isView(chunk)) {
            chunks.push(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
          } else if (typeof chunk === "string") {
            chunks.push(new TextEncoder().encode(chunk));
          } else {
            throw new TypeError("Unsupported writable chunk type");
          }
        },
        async close() {
          if (closed || aborted) return;
          closed = true;
          let total = 0;
          for (const part of chunks) total += part.byteLength;
          const combined = new Uint8Array(total);
          let offset = 0;
          for (const part of chunks) {
            combined.set(part, offset);
            offset += part.byteLength;
          }
          await ipcRenderer.invoke("desktop:write-file", { filePath, bytes: combined });
        },
        async abort() {
          aborted = true;
          chunks.length = 0;
        },
      };
    },
    async queryPermission() {
      return "granted";
    },
    async requestPermission() {
      return "granted";
    },
    async remove() {
      await ipcRenderer.invoke("desktop:remove-empty-file", filePath);
    },
    async isSameEntry(other) {
      return Boolean(other && other.__desktopPath === filePath);
    },
  };
}

contextBridge.exposeInMainWorld("desktop3DBuilder", {
  isDesktop: true,
  platform: process.platform,
  async showSaveFilePicker(options = {}) {
    const picked = await ipcRenderer.invoke("desktop:show-save-dialog", options);
    if (!picked) throw abortError();
    return createDesktopFileHandle(picked);
  },
  async showOpenFilePicker(options = {}) {
    const picked = await ipcRenderer.invoke("desktop:show-open-dialog", options);
    if (!picked || picked.length === 0) throw abortError();
    return picked.map(createDesktopFileHandle);
  },
  onOpenFiles(listener) {
    if (typeof listener !== "function") return () => {};
    const handler = (_event, entries) => {
      if (!Array.isArray(entries) || entries.length === 0) return;
      listener(entries.map(createDesktopFileHandle));
    };
    ipcRenderer.on("desktop:open-files", handler);
    void ipcRenderer.invoke("desktop:take-pending-files").then((entries) => {
      if (Array.isArray(entries) && entries.length > 0) {
        listener(entries.map(createDesktopFileHandle));
      }
    }).catch(() => undefined);
    return () => ipcRenderer.removeListener("desktop:open-files", handler);
  },
  openExternal(url) {
    return ipcRenderer.invoke("desktop:open-external", url);
  },
  getBackupFolder() {
    return ipcRenderer.invoke("desktop:get-backup-folder");
  },
  chooseBackupFolder(options = {}) {
    return ipcRenderer.invoke("desktop:choose-backup-folder", options);
  },
  forgetBackupFolder() {
    return ipcRenderer.invoke("desktop:forget-backup-folder");
  },
  listBackupFolder() {
    return ipcRenderer.invoke("desktop:backup-list");
  },
  statBackupFile(fileName) {
    return ipcRenderer.invoke("desktop:backup-stat", fileName);
  },
  readBackupFile(fileName) {
    return ipcRenderer.invoke("desktop:backup-read", fileName);
  },
  writeBackupFile(fileName, bytes) {
    return ipcRenderer.invoke("desktop:backup-write", { fileName, bytes });
  },
  removeBackupFile(fileName) {
    return ipcRenderer.invoke("desktop:backup-remove", fileName);
  },
  async pickBackupFile() {
    const result = await ipcRenderer.invoke("desktop:pick-backup-file");
    if (!result || result.status !== "picked" || !result.file) {
      return { status: result?.status === "cancelled" ? "cancelled" : "unavailable" };
    }
    return { status: "picked", file: createDesktopFileHandle(result.file) };
  },
  detectSlicers(customPaths = {}) {
    return ipcRenderer.invoke("desktop:detect-slicers", customPaths);
  },
  browseSlicerExecutable(options = {}) {
    return ipcRenderer.invoke("desktop:browse-slicer-executable", options);
  },
  syncSlicerMenu(enabledIds = []) {
    return ipcRenderer.invoke("desktop:sync-slicer-menu", enabledIds);
  },
  launchSlicer(payload) {
    return ipcRenderer.invoke("desktop:launch-slicer", payload);
  },
  onSendToSlicer(listener) {
    if (typeof listener !== "function") return () => {};
    const handler = (_event, slicerId) => {
      if (typeof slicerId === "string" && slicerId) listener(slicerId);
    };
    ipcRenderer.on("desktop:send-to-slicer", handler);
    return () => ipcRenderer.removeListener("desktop:send-to-slicer", handler);
  },
});
