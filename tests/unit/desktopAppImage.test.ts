// @vitest-environment jsdom
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runsOnThisComputer } from "@/lib/appUpdate";
import { isDesktopApp } from "@/lib/desktopBridge";
import {
  allowBackupFolder,
  allowBackupFolderForSave,
  backupFolderState,
  backupFolderSupported,
  chooseBackupFolder,
  forgetBackupFolder,
  pickBackupFromFolder,
  writeFullBackupIntoFolder,
} from "@/lib/fileBackups";
import { lylFileAccessSupported, onLylFilesLaunched, type LylFileHandle } from "@/lib/lylFileAccess";
import { offlineAvailable } from "@/lib/offlineSupport";

const require = createRequire(import.meta.url);
const { APP_ORIGIN, mimeTypeForPath, resolveAppAssetPath } = require("../../apps/desktop/protocol.cjs") as {
  APP_ORIGIN: string;
  mimeTypeForPath: (filePath: string) => string;
  resolveAppAssetPath: (webRoot: string, requestUrl: string) => string | null;
};
const { extractLaunchFiles, isLaunchableFile } = require("../../apps/desktop/file-args.cjs") as {
  extractLaunchFiles: (argv: string[], cwd?: string, isPackaged?: boolean) => string[];
  isLaunchableFile: (filePath: string) => boolean;
};
const {
  readBackupFolderConfig,
  resolveBackupChildPath,
  resolveExistingBackupDir,
  suggestBackupFolderDefaultPath,
  writeBackupFolderConfig,
} = require("../../apps/desktop/backup-folder.cjs") as {
  readBackupFolderConfig: (configFile: string) => string | null;
  resolveBackupChildPath: (backupDir: string, fileName: string) => string;
  resolveExistingBackupDir: (configFile: string) => { path: string; name: string } | null;
  suggestBackupFolderDefaultPath: (suggestedName: string, baseDirs: string[], fallbackDir: string) => string;
  writeBackupFolderConfig: (configFile: string, dirPath: string | null) => { path: string; name: string } | null;
};

describe("desktop AppImage protocol and file argument helpers", () => {
  const dirs: string[] = [];
  const tempDir = () => {
    const dir = mkdtempSync(path.join(tmpdir(), "3d-builder-desktop-test-"));
    dirs.push(dir);
    return dir;
  };

  afterEach(() => {
    while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
    delete (window as unknown as { desktop3DBuilder?: unknown }).desktop3DBuilder;
  });

  it("resolves app:// URLs safely inside webRoot and blocks traversal or foreign origins", () => {
    const root = tempDir();
    mkdirSync(path.join(root, "guide"), { recursive: true });
    writeFileSync(path.join(root, "index.html"), "<html></html>");
    writeFileSync(path.join(root, "view.html"), "<html></html>");
    writeFileSync(path.join(root, "guide", "index.html"), "<html></html>");
    writeFileSync(path.join(root, "manifold.wasm"), new Uint8Array([0, 97, 115, 109]));

    expect(resolveAppAssetPath(root, `${APP_ORIGIN}/`)).toBe(path.join(root, "index.html"));
    expect(resolveAppAssetPath(root, `${APP_ORIGIN}/view.html`)).toBe(path.join(root, "view.html"));
    expect(resolveAppAssetPath(root, `${APP_ORIGIN}/guide/`)).toBe(path.join(root, "guide", "index.html"));
    expect(resolveAppAssetPath(root, `${APP_ORIGIN}/guide`)).toBe(path.join(root, "guide", "index.html"));
    expect(resolveAppAssetPath(root, `${APP_ORIGIN}/manifold.wasm`)).toBe(path.join(root, "manifold.wasm"));
    expect(resolveAppAssetPath(root, `${APP_ORIGIN}/../etc/passwd`)).toBeNull();
    expect(resolveAppAssetPath(root, `${APP_ORIGIN}/%2e%2e/package.json`)).toBeNull();
    expect(resolveAppAssetPath(root, "https://example.com/index.html")).toBeNull();

    expect(mimeTypeForPath("manifold.wasm")).toBe("application/wasm");
    expect(mimeTypeForPath("chunk.js")).toBe("text/javascript; charset=utf-8");
    expect(mimeTypeForPath("logo.svg")).toBe("image/svg+xml");
  });

  it("extracts existing launchable 3D/design files from CLI argv while ignoring flags and unknown files", () => {
    const dir = tempDir();
    const lyl = path.join(dir, "bracket.lyl");
    const stl = path.join(dir, "gear.STL");
    const txt = path.join(dir, "notes.txt");
    writeFileSync(lyl, "zip");
    writeFileSync(stl, "solid");
    writeFileSync(txt, "hello");

    expect(isLaunchableFile(lyl)).toBe(true);
    expect(isLaunchableFile(stl)).toBe(true);
    expect(isLaunchableFile(txt)).toBe(false);

    expect(
      extractLaunchFiles(["/usr/bin/3d-builder", "--no-sandbox", "bracket.lyl", "gear.STL", "notes.txt", "missing.lyl"], dir, true),
    ).toEqual([lyl, stl]);
    expect(
      extractLaunchFiles(["electron", ".", "--inspect", lyl], dir, false),
    ).toEqual([lyl]);
  });

  it("routes desktop bridge file pickers, launch events, and disables browser PWA prompts", async () => {
    const fakeFile = new File(["test"], "part.lyl");
    const fakeHandle: LylFileHandle = {
      name: "part.lyl",
      getFile: async () => fakeFile,
      createWritable: async () => ({ write: async () => {}, close: async () => {}, abort: async () => {} }),
    };
    const unsubscribe = vi.fn();
    let capturedListener: ((handles: LylFileHandle[]) => void) | null = null;

    (window as unknown as { desktop3DBuilder: unknown }).desktop3DBuilder = {
      isDesktop: true,
      platform: "linux",
      showSaveFilePicker: vi.fn(async () => fakeHandle),
      showOpenFilePicker: vi.fn(async () => [fakeHandle]),
      onOpenFiles: (listener: (handles: LylFileHandle[]) => void) => {
        capturedListener = listener;
        return unsubscribe;
      },
    };

    expect(isDesktopApp()).toBe(true);
    expect(offlineAvailable()).toBe(false);
    expect(runsOnThisComputer("localhost")).toBe(false);
    expect(lylFileAccessSupported()).toBe(true);

    const received: Array<{ file: File; handle: LylFileHandle }> = [];
    const stop = onLylFilesLaunched((file, handle) => received.push({ file, handle }));
    capturedListener!([fakeHandle]);
    await Promise.resolve();
    expect(received).toHaveLength(1);
    expect(received[0].file.name).toBe("part.lyl");
    expect(received[0].handle).toBe(fakeHandle);
    stop?.();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("persists backup folder config safely and blocks traversal outside the backup folder", () => {
    const root = tempDir();
    const configFile = path.join(root, "userData", "backup-folder.json");
    const projectsDir = path.join(root, "Projects");
    mkdirSync(projectsDir, { recursive: true });

    expect(readBackupFolderConfig(configFile)).toBeNull();
    expect(resolveExistingBackupDir(configFile)).toBeNull();

    expect(writeBackupFolderConfig(configFile, projectsDir)).toEqual({ path: projectsDir, name: "Projects" });
    expect(resolveExistingBackupDir(configFile)).toEqual({ path: projectsDir, name: "Projects" });
    expect(suggestBackupFolderDefaultPath("Projects", [root], path.join(root, "Documents"))).toBe(projectsDir);
    expect(suggestBackupFolderDefaultPath("../etc", [root], path.join(root, "Documents"))).toBe(path.join(root, "Documents"));

    expect(resolveBackupChildPath(projectsDir, "layerling-backup-2026-12-22.zip")).toBe(
      path.join(projectsDir, "layerling-backup-2026-12-22.zip"),
    );
    expect(() => resolveBackupChildPath(projectsDir, "../secret.txt")).toThrow();
    expect(() => resolveBackupChildPath(projectsDir, "sub/file.zip")).toThrow();
    expect(() => resolveBackupChildPath(projectsDir, "..")).toThrow();

    writeBackupFolderConfig(configFile, null);
    expect(resolveExistingBackupDir(configFile)).toBeNull();
  });

  it("keeps desktop backup folder granted across launches and writes backups without re-prompting", async () => {
    const files = new Map<string, Uint8Array>();
    let storedDir: { path: string; name: string } | null = null;
    const restoredFile = new File(["zip-content"], "layerling-backup-2026-12-22-10-00.zip");
    const restoredHandle: LylFileHandle = {
      name: restoredFile.name,
      getFile: async () => restoredFile,
      createWritable: async () => ({ write: async () => {}, close: async () => {}, abort: async () => {} }),
    };

    (window as unknown as { desktop3DBuilder: unknown }).desktop3DBuilder = {
      isDesktop: true,
      platform: "linux",
      showSaveFilePicker: vi.fn(),
      showOpenFilePicker: vi.fn(),
      onOpenFiles: () => () => {},
      getBackupFolder: vi.fn(async () => storedDir),
      chooseBackupFolder: vi.fn(async () => {
        storedDir = { path: "/home/user/Projects", name: "Projects" };
        return storedDir;
      }),
      forgetBackupFolder: vi.fn(async () => {
        storedDir = null;
      }),
      listBackupFolder: vi.fn(async () => [...files.keys()]),
      statBackupFile: vi.fn(async (name: string) => {
        const bytes = files.get(name);
        return bytes ? { exists: true, size: bytes.byteLength, lastModified: 1 } : { exists: false };
      }),
      readBackupFile: vi.fn(async (name: string) => {
        const bytes = files.get(name)!;
        return { name, size: bytes.byteLength, lastModified: 1, bytes };
      }),
      writeBackupFile: vi.fn(async (name: string, bytes: Uint8Array) => {
        files.set(name, new Uint8Array(bytes));
        return { size: bytes.byteLength, lastModified: 1 };
      }),
      removeBackupFile: vi.fn(async (name: string) => {
        files.delete(name);
      }),
      pickBackupFile: vi.fn(async () => ({ status: "picked", file: restoredHandle })),
    };

    expect(backupFolderSupported()).toBe(true);
    expect(await backupFolderState()).toBeNull();

    expect(await chooseBackupFolder()).toBe("Projects");
    expect(await backupFolderState()).toEqual({ name: "Projects", permission: "granted" });
    expect(await allowBackupFolder()).toBe(true);
    expect(await allowBackupFolderForSave()).toBe("allowed");

    const outcome = await writeFullBackupIntoFolder(new Blob(["backup-zip-bytes"]), new Date(2026, 11, 22, 9, 0, 0));
    expect(outcome).toBe("written");
    expect(files.size).toBe(1);

    expect(await pickBackupFromFolder()).toBe(restoredFile);

    await forgetBackupFolder();
    expect(await backupFolderState()).toBeNull();
  });
});
