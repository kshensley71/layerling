// @vitest-environment jsdom
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runsOnThisComputer } from "@/lib/appUpdate";
import { isDesktopApp } from "@/lib/desktopBridge";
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
});
