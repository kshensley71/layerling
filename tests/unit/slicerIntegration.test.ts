// @vitest-environment jsdom
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SlicerSettingsSection } from "@/components/workplane/SlicerSettingsSection";
import {
  SLICER_CATALOG,
  SLICER_SETTINGS_STORAGE_KEY,
  enabledSlicersOf,
  readSlicerSettings,
  writeSlicerSettings,
} from "@/lib/slicerSettings";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const require = createRequire(import.meta.url);
const {
  SLICER_SPECS,
  buildSlicerLaunchCommand,
  cleanChildEnv,
  detectSlicers,
  resolveSlicerTarget,
  sanitizeExportFileName,
  writeSlicerExportFile,
} = require("../../apps/desktop/slicers.cjs") as {
  SLICER_SPECS: Array<{ id: string; name: string }>;
  buildSlicerLaunchCommand: (target: unknown, filePath: string) => { command: string; args: string[] };
  cleanChildEnv: (env: Record<string, string | undefined>) => Record<string, string | undefined>;
  detectSlicers: (customPaths?: Record<string, string>, options?: Record<string, unknown>) => Array<{
    id: string;
    name: string;
    found: boolean;
    source: string;
    displayPath: string;
  }>;
  resolveSlicerTarget: (id: string, customPath?: string, options?: Record<string, unknown>) => {
    id: string;
    name: string;
    source: string;
    kind: string;
    executable?: string;
    appId?: string;
    displayPath: string;
  } | null;
  sanitizeExportFileName: (name: string) => string;
  writeSlicerExportFile: (dir: string, fileName: string, bytes: Uint8Array, maxKept?: number) => Promise<string>;
};

describe("slicer integration (Anycubic Slicer Next, Snapmaker Orca, OrcaSlicer)", () => {
  const dirs: string[] = [];
  let root: Root | null = null;

  const tempDir = () => {
    const dir = mkdtempSync(path.join(tmpdir(), "3d-builder-slicer-test-"));
    dirs.push(dir);
    return dir;
  };

  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
    window.localStorage.clear();
    delete (window as unknown as { desktop3DBuilder?: unknown }).desktop3DBuilder;
    while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it("exposes all three requested slicers in both desktop specs and web catalog", () => {
    expect(SLICER_SPECS.map((s) => s.name)).toEqual([
      "Anycubic Slicer Next",
      "Snapmaker Orca",
      "OrcaSlicer",
    ]);
    expect(SLICER_CATALOG.map((s) => s.name)).toEqual([
      "Anycubic Slicer Next",
      "Snapmaker Orca",
      "OrcaSlicer",
    ]);
  });

  it("detects PATH binaries, AppImages, Flatpaks, and custom overrides and builds safe launch commands", () => {
    const base = tempDir();
    const binDir = path.join(base, "bin");
    const appImageDir = path.join(base, "Applications");
    const homeDir = path.join(base, "home");
    mkdirSync(binDir, { recursive: true });
    mkdirSync(appImageDir, { recursive: true });
    mkdirSync(path.join(homeDir, ".local", "share", "flatpak", "app", "com.snapmaker.Orca"), { recursive: true });

    const orcaBin = path.join(binDir, "orca-slicer");
    const flatpakBin = path.join(binDir, "flatpak");
    const anycubicAppImage = path.join(appImageDir, "AnycubicSlicerNext-1.3.0.AppImage");
    const customBinary = path.join(base, "custom-orca.AppImage");
    for (const file of [orcaBin, flatpakBin, anycubicAppImage, customBinary]) {
      writeFileSync(file, "#!/bin/sh\n");
      chmodSync(file, 0o755);
    }

    const opts = { envPath: binDir, homeDir, appImageDirs: [appImageDir] };
    const detected = detectSlicers({}, opts);
    expect(detected.find((s) => s.id === "orcaslicer")).toMatchObject({ found: true, source: "binary", displayPath: orcaBin });
    expect(detected.find((s) => s.id === "anycubic-slicer-next")).toMatchObject({ found: true, source: "appimage", displayPath: anycubicAppImage });
    expect(detected.find((s) => s.id === "snapmaker-orca")).toMatchObject({ found: true, source: "flatpak", displayPath: "Flatpak (com.snapmaker.Orca)" });

    const flatpakTarget = resolveSlicerTarget("snapmaker-orca", "", opts);
    expect(buildSlicerLaunchCommand(flatpakTarget, "/tmp/part.3mf")).toEqual({
      command: "flatpak",
      args: ["run", "--file-forwarding", "com.snapmaker.Orca", "@@", "/tmp/part.3mf", "@@"],
    });

    const customTarget = resolveSlicerTarget("orcaslicer", customBinary, opts);
    expect(customTarget).toMatchObject({ source: "custom", executable: customBinary });
    expect(buildSlicerLaunchCommand(customTarget, "/tmp/part.3mf")).toEqual({
      command: customBinary,
      args: ["/tmp/part.3mf"],
    });

    const cleaned = cleanChildEnv({
      PATH: "/usr/bin",
      HOME: "/home/user",
      APPIMAGE: "/opt/3D-Builder.AppImage",
      APPDIR: "/tmp/.mount_3d",
      LD_LIBRARY_PATH: "/tmp/.mount_3d/usr/lib",
      ELECTRON_RUN_AS_NODE: "1",
    });
    expect(cleaned.PATH).toBe("/usr/bin");
    expect(cleaned.APPIMAGE).toBeUndefined();
    expect(cleaned.APPDIR).toBeUndefined();
    expect(cleaned.LD_LIBRARY_PATH).toBeUndefined();
    expect(cleaned.ELECTRON_RUN_AS_NODE).toBeUndefined();
  });

  it("writes sanitized .3mf slicer exports and prunes older temporary exports", async () => {
    const exportDir = tempDir();
    expect(sanitizeExportFileName("../../My Part?.3mf")).toBe("My Part_.3mf");
    expect(sanitizeExportFileName("bracket")).toBe("bracket.3mf");

    const paths: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      const file = await writeSlicerExportFile(exportDir, `part-${i}.3mf`, new Uint8Array([1, 2, 3, i]), 2);
      paths.push(file);
      await new Promise((r) => setTimeout(r, 15));
    }
    expect(readdirSync(exportDir).length).toBe(2);
    expect(readFileSync(paths.at(-1)!)).toEqual(Buffer.from([1, 2, 3, 3]));
  });

  it("persists slicer enable toggles in settings, syncs the desktop File menu, and lets users browse paths", async () => {
    const syncSlicerMenu = vi.fn(async () => undefined);
    const browseSlicerExecutable = vi.fn(async () => "/home/user/Applications/SnapmakerOrca.AppImage");
    const detectSlicersMock = vi.fn(async () => [
      { id: "anycubic-slicer-next", name: "Anycubic Slicer Next", found: false, source: "none", displayPath: "" },
      { id: "snapmaker-orca", name: "Snapmaker Orca", found: false, source: "none", displayPath: "" },
      { id: "orcaslicer", name: "OrcaSlicer", found: true, source: "binary", displayPath: "/usr/bin/orca-slicer" },
    ]);

    (window as unknown as { desktop3DBuilder: unknown }).desktop3DBuilder = {
      isDesktop: true,
      platform: "linux",
      showSaveFilePicker: vi.fn(),
      showOpenFilePicker: vi.fn(),
      onOpenFiles: () => () => {},
      syncSlicerMenu,
      browseSlicerExecutable,
      detectSlicers: detectSlicersMock,
    };

    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root!.render(createElement(SlicerSettingsSection));
    });

    expect(enabledSlicersOf(readSlicerSettings()).map((s) => s.id)).toEqual([
      "anycubic-slicer-next",
      "snapmaker-orca",
      "orcaslicer",
    ]);

    const checkboxes = container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect(checkboxes.length).toBe(3);

    // Disable Anycubic Slicer Next -> removed from File menu and synced to desktop menu.
    await act(async () => {
      checkboxes[0].click();
    });
    expect(enabledSlicersOf(readSlicerSettings()).map((s) => s.id)).toEqual([
      "snapmaker-orca",
      "orcaslicer",
    ]);
    expect(syncSlicerMenu).toHaveBeenLastCalledWith(["snapmaker-orca", "orcaslicer"]);

    // Click Browse on Snapmaker Orca -> stores custom AppImage path.
    const browseButtons = Array.from(container.querySelectorAll("button")).filter((btn) => btn.textContent?.includes("Browse"));
    await act(async () => {
      browseButtons[1].click();
    });
    expect(readSlicerSettings()["snapmaker-orca"].customPath).toBe("/home/user/Applications/SnapmakerOrca.AppImage");
    expect(JSON.parse(window.localStorage.getItem(SLICER_SETTINGS_STORAGE_KEY) || "{}")["snapmaker-orca"].enabled).toBe(true);

    // Re-enabling Anycubic Slicer Next adds it back to the File menu.
    writeSlicerSettings({
      ...readSlicerSettings(),
      "anycubic-slicer-next": { enabled: true, customPath: "" },
    });
    expect(enabledSlicersOf(readSlicerSettings()).map((s) => s.id)).toEqual([
      "anycubic-slicer-next",
      "snapmaker-orca",
      "orcaslicer",
    ]);
  });

  it("wires Send to slicer into both Print and File ribbon menus with an independent dropdown portal", () => {
    const src = readFileSync("apps/web/src/components/workplane/SecondaryToolbar.tsx", "utf8");

    const printToolsStart = src.indexOf("const printTools = [");
    const printToolsEnd = src.indexOf("const modifyTools = [", printToolsStart);
    const printToolsBlock = src.slice(printToolsStart, printToolsEnd);
    expect(printToolsBlock).toContain('id: "print-send-to-slicer"');
    expect(printToolsBlock).toContain('toggleSlicerMenu(event?.currentTarget ?? null, "print-send-to-slicer")');

    const fileToolsStart = src.indexOf("const fileToolsShipped = [");
    const fileToolsEnd = src.indexOf("const fileTools = ordered(", fileToolsStart);
    const fileToolsBlock = src.slice(fileToolsStart, fileToolsEnd);
    expect(fileToolsBlock).toContain('id: "send-to-slicer"');

    // Command palette keeps per-slicer direct commands rather than duplicating the dropdown trigger.
    expect(src).toContain('printTools.filter((tool) => tool.id !== "print-send-to-slicer")');

    // Dropdown portal lives outside the File ("manage") group conditional so Print -> Send to slicer works even if File is hidden.
    const manageStart = src.indexOf('ribbonGroupShown("manage", ribbonHidden, fileShown)');
    const portalStart = src.indexOf("slicerMenuOpen && enabledSlicers.length > 0 && typeof document !== \"undefined\"", manageStart);
    const manageBlockBeforePortal = src.slice(manageStart, portalStart);
    expect(manageBlockBeforePortal).toContain(") : null}");
  });
});
