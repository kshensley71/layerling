import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const desktopDir = join(repositoryRoot, "apps", "desktop");
const exportDir = join(repositoryRoot, "apps", "web", ".next-export");
const stagedWebDir = join(desktopDir, "web");
const stagedIconsDir = join(desktopDir, "icons");

const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
const skipExport = process.argv.includes("--skip-export");
const dirOnly = process.argv.includes("--dir-only");

function run(command, args, cwd = repositoryRoot, extraEnv = {}) {
  const result = spawnSync(command, args, {
    cwd,
    stdio: "inherit",
    env: { ...process.env, ...extraEnv },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

// 1. Sync version from root package.json into apps/desktop/package.json
const rootPkg = JSON.parse(readFileSync(join(repositoryRoot, "package.json"), "utf8"));
const desktopPkgPath = join(desktopDir, "package.json");
const desktopPkg = JSON.parse(readFileSync(desktopPkgPath, "utf8"));
if (desktopPkg.version !== rootPkg.version) {
  desktopPkg.version = rootPkg.version;
  writeFileSync(desktopPkgPath, `${JSON.stringify(desktopPkg, null, 2)}\n`, "utf8");
}

// 2. Build static web export (contains the full CAD app, OCCT/Manifold WASM, fonts, and guide)
if (!skipExport || !existsSync(join(exportDir, "index.html"))) {
  run(process.execPath, [join(repositoryRoot, "scripts", "build-static-export.mjs")], repositoryRoot, {
    LAYERLING_TYPES_CHECKED: "1",
  });
}

// 3. Stage static web export and Linux desktop icons into apps/desktop/
rmSync(stagedWebDir, { recursive: true, force: true });
cpSync(exportDir, stagedWebDir, { recursive: true });
// Desktop bundles all assets locally and does not use a browser service worker.
rmSync(join(stagedWebDir, "sw.js"), { force: true });

rmSync(stagedIconsDir, { recursive: true, force: true });
mkdirSync(stagedIconsDir, { recursive: true });
const brandAssetsDir = join(repositoryRoot, "apps", "web", "public", "assets", "layerling");
cpSync(join(brandAssetsDir, "layerling-icon-192.png"), join(stagedIconsDir, "192x192.png"));
cpSync(join(brandAssetsDir, "layerling-icon-512.png"), join(stagedIconsDir, "512x512.png"));

// 4. Install desktop dependencies if needed
if (!existsSync(join(desktopDir, "node_modules", "electron"))) {
  run(npmCmd, ["install"], desktopDir);
}

// 5. Package the self-contained Linux AppImage
const packScript = dirOnly ? "pack:dir" : "pack:appimage";
run(npmCmd, ["run", packScript], desktopDir);

console.log(`Desktop build complete in ${resolve(repositoryRoot, "dist-desktop")}`);
