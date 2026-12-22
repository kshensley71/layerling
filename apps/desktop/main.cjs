"use strict";

const { spawn } = require("node:child_process");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { Readable } = require("node:stream");
const { app, BrowserWindow, Menu, dialog, ipcMain, protocol, shell } = require("electron");
const { APP_ORIGIN, APP_SCHEME, mimeTypeForPath, resolveAppAssetPath } = require("./protocol.cjs");
const { extractLaunchFiles } = require("./file-args.cjs");
const {
  resolveBackupChildPath,
  resolveExistingBackupDir,
  suggestBackupFolderDefaultPath,
  writeBackupFolderConfig,
} = require("./backup-folder.cjs");
const {
  SLICER_SPECS,
  buildSlicerLaunchCommand,
  cleanChildEnv,
  detectSlicers,
  resolveSlicerTarget,
  writeSlicerExportFile,
} = require("./slicers.cjs");

app.setName("3D Craftsman");

// Migrate existing userData (saved designs, settings, backup folder) from the prior
// "3D Builder" name on first launch after upgrading, so no user data is lost.
const legacyUserData = path.join(app.getPath("appData"), "3D Builder");
const currentUserData = app.getPath("userData");
if (legacyUserData !== currentUserData && fs.existsSync(legacyUserData) && !fs.existsSync(currentUserData)) {
  try {
    fs.renameSync(legacyUserData, currentUserData);
  } catch {
    app.setPath("userData", legacyUserData);
  }
}

if (process.env.ELECTRON_DISABLE_GPU === "1") {
  app.disableHardwareAcceleration();
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
      allowServiceWorkers: false,
    },
  },
]);

const singleInstance = app.requestSingleInstanceLock();
if (!singleInstance) {
  app.quit();
}

const allowedFiles = new Set();
let pendingLaunchFiles = [];
let mainWindow = null;

function webRootPath() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, "web");
  }
  const staged = path.join(__dirname, "web");
  if (fs.existsSync(path.join(staged, "index.html"))) return staged;
  return path.resolve(__dirname, "..", "web", ".next-export");
}

function appIconPath() {
  const icon = path.join(webRootPath(), "assets", "layerling", "layerling-icon-512.png");
  return fs.existsSync(icon) ? icon : undefined;
}

function registerAllowedFile(filePath) {
  const resolved = path.resolve(filePath);
  allowedFiles.add(resolved);
  return { path: resolved, name: path.basename(resolved) };
}

function assertAllowedFile(filePath) {
  if (typeof filePath !== "string" || !filePath) throw new Error("Invalid file path");
  const resolved = path.resolve(filePath);
  if (!allowedFiles.has(resolved)) throw new Error("File access denied");
  return resolved;
}

function pickerFoldersFile() {
  return path.join(app.getPath("userData"), "picker-folders.json");
}

function readPickerFolders() {
  try {
    return JSON.parse(fs.readFileSync(pickerFoldersFile(), "utf8")) || {};
  } catch {
    return {};
  }
}

function rememberPickerFolder(pickerId, filePath) {
  if (!pickerId || !filePath) return;
  try {
    const folders = readPickerFolders();
    folders[String(pickerId)] = path.dirname(path.resolve(filePath));
    fs.writeFileSync(pickerFoldersFile(), JSON.stringify(folders, null, 2), "utf8");
  } catch {
    // Ignore persistence errors
  }
}

function dialogFiltersFromPickerTypes(types) {
  if (!Array.isArray(types) || types.length === 0) return undefined;
  const filters = [];
  for (const type of types) {
    if (!type || typeof type !== "object") continue;
    const extSet = new Set();
    const accept = type.accept;
    if (accept && typeof accept === "object") {
      for (const list of Object.values(accept)) {
        const values = Array.isArray(list) ? list : [list];
        for (const ext of values) {
          if (typeof ext === "string" && ext.trim()) {
            extSet.add(ext.trim().replace(/^\./, ""));
          }
        }
      }
    }
    if (extSet.size > 0) {
      filters.push({
        name: typeof type.description === "string" && type.description.trim() ? type.description.trim() : "Files",
        extensions: [...extSet],
      });
    }
  }
  return filters.length > 0 ? filters : undefined;
}

function windowStateFile() {
  return path.join(app.getPath("userData"), "window-state.json");
}

function loadWindowState() {
  try {
    const parsed = JSON.parse(fs.readFileSync(windowStateFile(), "utf8"));
    if (parsed && Number.isFinite(parsed.width) && Number.isFinite(parsed.height)) {
      return {
        width: Math.max(800, Math.min(4096, Math.round(parsed.width))),
        height: Math.max(600, Math.min(2160, Math.round(parsed.height))),
        x: Number.isFinite(parsed.x) ? Math.round(parsed.x) : undefined,
        y: Number.isFinite(parsed.y) ? Math.round(parsed.y) : undefined,
        maximized: parsed.maximized === true,
      };
    }
  } catch {
    // Default bounds on first run
  }
  return { width: 1360, height: 860, maximized: false };
}

function saveWindowState(win) {
  if (!win || win.isDestroyed()) return;
  try {
    const maximized = win.isMaximized();
    const bounds = maximized ? win.getNormalBounds() : win.getBounds();
    fs.writeFileSync(
      windowStateFile(),
      JSON.stringify({ ...bounds, maximized }, null, 2),
      "utf8",
    );
  } catch {
    // Ignore persistence errors
  }
}

function deliverOpenFiles(filePaths) {
  if (!filePaths || filePaths.length === 0) return;
  const entries = filePaths.map(registerAllowedFile);
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isLoading()) {
    mainWindow.webContents.send("desktop:open-files", entries);
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  } else {
    pendingLaunchFiles.push(...entries);
  }
}

function openExternalSafe(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      void shell.openExternal(parsed.href);
    }
  } catch {
    // Ignore invalid URLs
  }
}

let menuSlicers = SLICER_SPECS.map((slicer) => ({ id: slicer.id, name: slicer.name }));

function buildMenu() {
  const template = [
    {
      label: "File",
      submenu: [
        {
          label: "Open File…",
          accelerator: "CmdOrCtrl+O",
          click: async () => {
            const win = BrowserWindow.getFocusedWindow() || mainWindow;
            const res = await dialog.showOpenDialog(win || undefined, {
              properties: ["openFile"],
              filters: [
                { name: "3D Craftsman & 3D Files", extensions: ["lyl", "skf", "stl", "3mf", "obj", "step", "stp", "svg"] },
                { name: "All Files", extensions: ["*"] },
              ],
            });
            if (!res.canceled && res.filePaths.length > 0) {
              deliverOpenFiles(res.filePaths);
            }
          },
        },
        ...(menuSlicers.length > 0
          ? [
              {
                label: "Send to Slicer",
                submenu: menuSlicers.map((slicer) => ({
                  label: slicer.name,
                  click: () => {
                    const win = BrowserWindow.getFocusedWindow() || mainWindow;
                    if (win && !win.isDestroyed()) {
                      win.webContents.send("desktop:send-to-slicer", slicer.id);
                    }
                  },
                })),
              },
            ]
          : []),
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "forceReload" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
        { type: "separator" },
        { role: "toggleDevTools" },
      ],
    },
    {
      label: "Window",
      submenu: [
        { role: "minimize" },
        { role: "close" },
      ],
    },
    {
      label: "Help",
      submenu: [
        {
          label: "3D Craftsman User Guide",
          click: () => {
            const guideWin = new BrowserWindow({
              width: 1100,
              height: 780,
              title: "3D Craftsman User Guide",
              icon: appIconPath(),
              autoHideMenuBar: true,
              webPreferences: {
                preload: path.join(__dirname, "preload.cjs"),
                contextIsolation: true,
                nodeIntegration: false,
                sandbox: true,
              },
            });
            void guideWin.loadURL(`${APP_ORIGIN}/guide/index.html`);
          },
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function attachWindowNavigationGuards(win) {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(`${APP_ORIGIN}/`) || url === APP_ORIGIN || url === "about:blank") {
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          icon: appIconPath(),
          autoHideMenuBar: true,
          webPreferences: {
            preload: path.join(__dirname, "preload.cjs"),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        },
      };
    }
    openExternalSafe(url);
    return { action: "deny" };
  });

  win.webContents.on("will-navigate", (event, url) => {
    if (url.startsWith(`${APP_ORIGIN}/`) || url === APP_ORIGIN) return;
    event.preventDefault();
    openExternalSafe(url);
  });
}

function createMainWindow() {
  const state = loadWindowState();
  const win = new BrowserWindow({
    width: state.width,
    height: state.height,
    x: state.x,
    y: state.y,
    minWidth: 800,
    minHeight: 600,
    title: "3D Craftsman",
    icon: appIconPath(),
    backgroundColor: "#fafaf9",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  if (state.maximized) win.maximize();
  attachWindowNavigationGuards(win);
  win.on("page-title-updated", (event) => {
    event.preventDefault();
    win.setTitle("3D Craftsman");
  });

  win.on("close", () => saveWindowState(win));
  win.on("closed", () => {
    if (mainWindow === win) mainWindow = null;
  });

  mainWindow = win;
  void win.loadURL(`${APP_ORIGIN}/`);
  return win;
}

function registerIpcHandlers() {
  ipcMain.handle("desktop:show-save-dialog", async (event, options = {}) => {
    const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
    const folders = readPickerFolders();
    const pickerId = typeof options.id === "string" ? options.id : "";
    const suggestedName = typeof options.suggestedName === "string" ? options.suggestedName : "design.lyl";
    const rememberedDir = pickerId && folders[pickerId] && fs.existsSync(folders[pickerId])
      ? folders[pickerId]
      : app.getPath("documents");
    const defaultPath = path.join(rememberedDir, path.basename(suggestedName));
    const filters = dialogFiltersFromPickerTypes(options.types);

    const res = await dialog.showSaveDialog(win || undefined, {
      defaultPath,
      filters,
    });
    if (res.canceled || !res.filePath) return null;
    rememberPickerFolder(pickerId, res.filePath);
    return registerAllowedFile(res.filePath);
  });

  ipcMain.handle("desktop:show-open-dialog", async (event, options = {}) => {
    const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
    const folders = readPickerFolders();
    const pickerId = typeof options.id === "string" ? options.id : "";
    const rememberedDir = pickerId && folders[pickerId] && fs.existsSync(folders[pickerId])
      ? folders[pickerId]
      : app.getPath("documents");
    const filters = dialogFiltersFromPickerTypes(options.types);
    const properties = ["openFile"];
    if (options.multiple) properties.push("multiSelections");

    const res = await dialog.showOpenDialog(win || undefined, {
      defaultPath: rememberedDir,
      filters,
      properties,
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    rememberPickerFolder(pickerId, res.filePaths[0]);
    return res.filePaths.map(registerAllowedFile);
  });

  ipcMain.handle("desktop:read-file", async (_event, filePath) => {
    const resolved = assertAllowedFile(filePath);
    const [stat, buffer] = await Promise.all([fsp.stat(resolved), fsp.readFile(resolved)]);
    return {
      name: path.basename(resolved),
      size: stat.size,
      lastModified: stat.mtimeMs,
      bytes: new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength),
    };
  });

  ipcMain.handle("desktop:write-file", async (_event, payload) => {
    const resolved = assertAllowedFile(payload?.filePath);
    const bytes = payload?.bytes instanceof Uint8Array
      ? payload.bytes
      : Buffer.isBuffer(payload?.bytes)
        ? payload.bytes
        : new Uint8Array(payload?.bytes || []);
    const tempPath = `${resolved}.tmp-${process.pid}-${Date.now()}`;
    try {
      await fsp.writeFile(tempPath, bytes);
      await fsp.rename(tempPath, resolved);
    } catch {
      await fsp.unlink(tempPath).catch(() => undefined);
      await fsp.writeFile(resolved, bytes);
    }
    const stat = await fsp.stat(resolved);
    return { size: stat.size, lastModified: stat.mtimeMs };
  });

  ipcMain.handle("desktop:remove-empty-file", async (_event, filePath) => {
    const resolved = assertAllowedFile(filePath);
    const stat = await fsp.stat(resolved).catch(() => null);
    if (stat && stat.isFile() && stat.size === 0) {
      await fsp.unlink(resolved).catch(() => undefined);
    }
  });

  ipcMain.handle("desktop:take-pending-files", () => {
    const files = pendingLaunchFiles;
    pendingLaunchFiles = [];
    return files;
  });

  ipcMain.handle("desktop:open-external", (_event, url) => {
    if (typeof url === "string") openExternalSafe(url);
  });

  const backupConfigFile = () => path.join(app.getPath("userData"), "backup-folder.json");
  const requireBackupDir = () => {
    const folder = resolveExistingBackupDir(backupConfigFile());
    if (!folder) throw new Error("Backup folder is not configured");
    return folder.path;
  };

  ipcMain.handle("desktop:get-backup-folder", () => {
    return resolveExistingBackupDir(backupConfigFile());
  });

  ipcMain.handle("desktop:choose-backup-folder", async (event, options = {}) => {
    const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
    const current = resolveExistingBackupDir(backupConfigFile());
    const suggestedName = typeof options?.suggestedName === "string" ? options.suggestedName : "";
    const defaultPath = current?.path || suggestBackupFolderDefaultPath(
      suggestedName,
      [app.getPath("home"), app.getPath("documents"), app.getPath("desktop")],
      app.getPath("documents"),
    );
    const res = await dialog.showOpenDialog(win || undefined, {
      defaultPath,
      properties: ["openDirectory", "createDirectory"],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    return writeBackupFolderConfig(backupConfigFile(), res.filePaths[0]);
  });

  ipcMain.handle("desktop:forget-backup-folder", () => {
    writeBackupFolderConfig(backupConfigFile(), null);
  });

  ipcMain.handle("desktop:backup-list", async () => {
    const dir = requireBackupDir();
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    return entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
  });

  ipcMain.handle("desktop:backup-stat", async (_event, fileName) => {
    const target = resolveBackupChildPath(requireBackupDir(), fileName);
    try {
      const stat = await fsp.stat(target);
      if (!stat.isFile()) return { exists: false };
      return { exists: true, size: stat.size, lastModified: stat.mtimeMs };
    } catch (error) {
      if (error && error.code === "ENOENT") return { exists: false };
      throw error;
    }
  });

  ipcMain.handle("desktop:backup-read", async (_event, fileName) => {
    const target = resolveBackupChildPath(requireBackupDir(), fileName);
    const [stat, buffer] = await Promise.all([fsp.stat(target), fsp.readFile(target)]);
    return {
      name: path.basename(target),
      size: stat.size,
      lastModified: stat.mtimeMs,
      bytes: new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength),
    };
  });

  ipcMain.handle("desktop:backup-write", async (_event, payload) => {
    const target = resolveBackupChildPath(requireBackupDir(), payload?.fileName);
    const bytes = payload?.bytes instanceof Uint8Array
      ? payload.bytes
      : Buffer.isBuffer(payload?.bytes)
        ? payload.bytes
        : new Uint8Array(payload?.bytes || []);
    const tempPath = `${target}.tmp-${process.pid}-${Date.now()}`;
    try {
      await fsp.writeFile(tempPath, bytes);
      await fsp.rename(tempPath, target);
    } catch {
      await fsp.unlink(tempPath).catch(() => undefined);
      await fsp.writeFile(target, bytes);
    }
    const stat = await fsp.stat(target);
    return { size: stat.size, lastModified: stat.mtimeMs };
  });

  ipcMain.handle("desktop:backup-remove", async (_event, fileName) => {
    const target = resolveBackupChildPath(requireBackupDir(), fileName);
    try {
      await fsp.unlink(target);
    } catch (error) {
      if (!error || error.code !== "ENOENT") throw error;
    }
  });

  ipcMain.handle("desktop:pick-backup-file", async (event) => {
    const folder = resolveExistingBackupDir(backupConfigFile());
    if (!folder) return { status: "unavailable" };
    const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
    const res = await dialog.showOpenDialog(win || undefined, {
      defaultPath: folder.path,
      properties: ["openFile"],
      filters: [
        { name: "3D Craftsman backup", extensions: ["zip", "lyl"] },
        { name: "All Files", extensions: ["*"] },
      ],
    });
    if (res.canceled || res.filePaths.length === 0) return { status: "cancelled" };
    return { status: "picked", file: registerAllowedFile(res.filePaths[0]) };
  });

  ipcMain.handle("desktop:detect-slicers", (_event, customPaths = {}) => {
    return detectSlicers(customPaths);
  });

  ipcMain.handle("desktop:browse-slicer-executable", async (event, options = {}) => {
    const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
    const currentPath = typeof options?.currentPath === "string" ? options.currentPath.trim() : "";
    let defaultPath = app.getPath("home");
    if (currentPath && fs.existsSync(path.dirname(currentPath))) {
      defaultPath = path.dirname(currentPath);
    } else if (fs.existsSync(path.join(app.getPath("home"), "Applications"))) {
      defaultPath = path.join(app.getPath("home"), "Applications");
    }
    const res = await dialog.showOpenDialog(win || undefined, {
      defaultPath,
      properties: ["openFile"],
      filters: [
        { name: "Applications & AppImages", extensions: ["AppImage", "appimage", "sh", "exe", "app"] },
        { name: "All Files", extensions: ["*"] },
      ],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    return res.filePaths[0];
  });

  ipcMain.handle("desktop:sync-slicer-menu", (_event, enabledIds = []) => {
    const allowed = new Set(Array.isArray(enabledIds) ? enabledIds.filter((id) => typeof id === "string") : []);
    menuSlicers = SLICER_SPECS
      .filter((spec) => allowed.has(spec.id))
      .map((spec) => ({ id: spec.id, name: spec.name }));
    buildMenu();
  });

  ipcMain.handle("desktop:launch-slicer", async (_event, payload = {}) => {
    const slicerId = typeof payload.slicerId === "string" ? payload.slicerId : "";
    const customPath = typeof payload.customPath === "string" ? payload.customPath : "";
    const spec = SLICER_SPECS.find((item) => item.id === slicerId);
    if (!spec) {
      return { ok: false, code: "not-found", error: "Unknown slicer" };
    }
    const target = resolveSlicerTarget(slicerId, customPath);
    if (!target) {
      return { ok: false, code: "not-found", slicerName: spec.name, error: `${spec.name} was not found` };
    }
    const exportDir = path.join(app.getPath("userData"), "slicer-exports");
    const filePath = await writeSlicerExportFile(exportDir, payload.fileName, payload.bytes);
    const { command, args } = buildSlicerLaunchCommand(target, filePath);

    return await new Promise((resolve) => {
      let settled = false;
      const done = (result) => {
        if (settled) return;
        settled = true;
        resolve(result);
      };
      try {
        const child = spawn(command, args, {
          detached: true,
          stdio: "ignore",
          env: cleanChildEnv(process.env),
        });
        child.once("error", (err) => {
          done({
            ok: false,
            code: "launch-failed",
            slicerName: spec.name,
            error: err instanceof Error ? err.message : String(err),
          });
        });
        child.once("spawn", () => {
          child.unref();
          done({
            ok: true,
            slicerName: spec.name,
            filePath,
            displayPath: target.displayPath,
          });
        });
      } catch (err) {
        done({
          ok: false,
          code: "launch-failed",
          slicerName: spec.name,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    });
  });
}

function registerAppProtocol() {
  const root = webRootPath();
  protocol.handle(APP_SCHEME, (request) => {
    const assetPath = resolveAppAssetPath(root, request.url);
    if (!assetPath) {
      return new Response("Not Found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
    }
    const stat = fs.statSync(assetPath);
    const stream = Readable.toWeb(fs.createReadStream(assetPath));
    const isImmutable = assetPath.includes(`${path.sep}_next${path.sep}static${path.sep}`);
    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": mimeTypeForPath(assetPath),
        "Content-Length": String(stat.size),
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": isImmutable ? "public, max-age=31536000, immutable" : "no-cache",
      },
    });
  });
}

if (singleInstance) {
  app.on("second-instance", (_event, argv, workingDirectory) => {
    const files = extractLaunchFiles(argv, workingDirectory, app.isPackaged);
    if (files.length > 0) {
      deliverOpenFiles(files);
    } else if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.on("open-file", (event, filePath) => {
    event.preventDefault();
    deliverOpenFiles([filePath]);
  });

  app.whenReady().then(() => {
    pendingLaunchFiles.push(
      ...extractLaunchFiles(process.argv, process.cwd(), app.isPackaged).map(registerAllowedFile),
    );
    registerAppProtocol();
    registerIpcHandlers();
    buildMenu();
    createMainWindow();

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}
