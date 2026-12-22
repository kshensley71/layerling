"use strict";

const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const SLICER_SPECS = [
  {
    id: "anycubic-slicer-next",
    name: "Anycubic Slicer Next",
    binaries: ["anycubic-slicer-next", "AnycubicSlicerNext", "anycubicslicernext", "AnycubicSlicer"],
    flatpakIds: ["com.anycubic.slicernext", "com.anycubic.AnycubicSlicerNext"],
    appImagePatterns: [/anycubic.*slicer.*next/i, /anycubicslicernext/i],
    optPaths: [
      "/opt/AnycubicSlicerNext/AnycubicSlicerNext",
      "/opt/AnycubicSlicerNext/bin/AnycubicSlicerNext",
      "/usr/bin/AnycubicSlicerNext",
      "/usr/bin/anycubic-slicer-next",
    ],
  },
  {
    id: "snapmaker-orca",
    name: "Snapmaker Orca",
    binaries: ["snapmaker-orca", "SnapmakerOrca", "snapmakerorca", "Snapmaker_Orca"],
    flatpakIds: ["com.snapmaker.Orca", "com.snapmaker.SnapmakerOrca", "io.github.snapmaker.OrcaSlicer"],
    appImagePatterns: [/snapmaker.*orca/i],
    optPaths: [
      "/opt/SnapmakerOrca/SnapmakerOrca",
      "/opt/Snapmaker-Orca/snapmaker-orca",
      "/usr/bin/snapmaker-orca",
      "/usr/bin/SnapmakerOrca",
    ],
  },
  {
    id: "orcaslicer",
    name: "OrcaSlicer",
    binaries: ["orca-slicer", "OrcaSlicer", "orcaslicer"],
    flatpakIds: ["io.github.softfever.OrcaSlicer"],
    appImagePatterns: [/^orca[-_ ]?slicer/i],
    optPaths: [
      "/opt/OrcaSlicer/OrcaSlicer",
      "/opt/orca-slicer/orca-slicer",
      "/usr/bin/orca-slicer",
      "/usr/bin/OrcaSlicer",
    ],
  },
];

const SLICER_BY_ID = new Map(SLICER_SPECS.map((spec) => [spec.id, spec]));

function isExecutableFile(filePath) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    if (process.platform === "win32") return true;
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function isReadableFile(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function findInPath(commandName, envPath = process.env.PATH || "") {
  if (!commandName || !envPath) return null;
  for (const dir of envPath.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, commandName);
    if (isExecutableFile(candidate)) return candidate;
  }
  return null;
}

function isFlatpakInstalled(appId, homeDir = os.homedir()) {
  const dirs = [
    path.join(homeDir, ".local", "share", "flatpak", "app", appId),
    path.join("/var/lib/flatpak/app", appId),
  ];
  for (const dir of dirs) {
    try {
      if (fs.statSync(dir).isDirectory()) return true;
    } catch {
      // Not installed in this root
    }
  }
  return false;
}

function findMatchingAppImage(patterns, searchDirs) {
  for (const dir of searchDirs) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    const matches = entries
      .filter((entry) => entry.isFile() && /\.appimage$/i.test(entry.name) && patterns.some((re) => re.test(entry.name)))
      .map((entry) => path.join(dir, entry.name))
      .sort()
      .reverse();
    for (const candidate of matches) {
      if (isExecutableFile(candidate) || isReadableFile(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

function resolveCustomCommand(rawPath, envPath = process.env.PATH || "") {
  const trimmed = typeof rawPath === "string" ? rawPath.trim() : "";
  if (!trimmed) return null;

  const flatpakMatch = /^flatpak\s+run\s+([A-Za-z0-9._-]+)$/.exec(trimmed);
  if (flatpakMatch) {
    return {
      source: "custom",
      kind: "flatpak",
      appId: flatpakMatch[1],
      displayPath: `flatpak run ${flatpakMatch[1]}`,
    };
  }

  const expanded = trimmed.startsWith("~/") ? path.join(os.homedir(), trimmed.slice(2)) : trimmed;
  if (expanded.includes(path.sep) || expanded.includes("/")) {
    const resolved = path.resolve(expanded);
    if (isReadableFile(resolved)) {
      return {
        source: "custom",
        kind: "binary",
        executable: resolved,
        displayPath: resolved,
      };
    }
    return null;
  }

  const found = findInPath(expanded, envPath);
  if (found) {
    return {
      source: "custom",
      kind: "binary",
      executable: found,
      displayPath: found,
    };
  }
  return null;
}

function resolveSlicerTarget(slicerId, customPath = "", options = {}) {
  const spec = SLICER_BY_ID.get(slicerId);
  if (!spec) return null;

  const envPath = options.envPath ?? (process.env.PATH || "");
  const homeDir = options.homeDir ?? os.homedir();
  const appImageDirs = options.appImageDirs ?? [
    path.join(homeDir, "Applications"),
    path.join(homeDir, "AppImages"),
    path.join(homeDir, ".local", "bin"),
    path.join(homeDir, "Downloads"),
    "/opt",
  ];

  if (typeof customPath === "string" && customPath.trim()) {
    const custom = resolveCustomCommand(customPath, envPath);
    if (custom) return { id: spec.id, name: spec.name, ...custom };
    return null;
  }

  for (const bin of spec.binaries) {
    const found = findInPath(bin, envPath);
    if (found) {
      return { id: spec.id, name: spec.name, source: "binary", kind: "binary", executable: found, displayPath: found };
    }
  }

  for (const optPath of spec.optPaths) {
    if (isExecutableFile(optPath)) {
      return { id: spec.id, name: spec.name, source: "binary", kind: "binary", executable: optPath, displayPath: optPath };
    }
  }

  const appImage = findMatchingAppImage(spec.appImagePatterns, appImageDirs);
  if (appImage) {
    return { id: spec.id, name: spec.name, source: "appimage", kind: "binary", executable: appImage, displayPath: appImage };
  }

  if (findInPath("flatpak", envPath)) {
    for (const appId of spec.flatpakIds) {
      if (isFlatpakInstalled(appId, homeDir)) {
        return {
          id: spec.id,
          name: spec.name,
          source: "flatpak",
          kind: "flatpak",
          appId,
          displayPath: `Flatpak (${appId})`,
        };
      }
    }
  }

  return null;
}

function detectSlicers(customPaths = {}, options = {}) {
  return SLICER_SPECS.map((spec) => {
    const customPath = typeof customPaths?.[spec.id] === "string" ? customPaths[spec.id] : "";
    const target = resolveSlicerTarget(spec.id, customPath, options);
    return {
      id: spec.id,
      name: spec.name,
      found: Boolean(target),
      source: target ? target.source : "none",
      displayPath: target ? target.displayPath : "",
    };
  });
}

function buildSlicerLaunchCommand(target, filePath) {
  if (!target || !filePath) throw new Error("Missing slicer target or model file");
  if (target.kind === "flatpak") {
    return {
      command: "flatpak",
      args: ["run", "--file-forwarding", target.appId, "@@", filePath, "@@"],
    };
  }
  return {
    command: target.executable,
    args: [filePath],
  };
}

function cleanChildEnv(baseEnv = process.env) {
  const env = { ...baseEnv };
  // Strip outer AppImage / Electron runtime variables so launching another AppImage slicer
  // does not inherit our Electron libraries or mount path.
  for (const key of ["APPIMAGE", "APPDIR", "ARGV0", "OWD", "LD_LIBRARY_PATH", "ELECTRON_RUN_AS_NODE"]) {
    delete env[key];
  }
  return env;
}

function sanitizeExportFileName(fileName) {
  const base = path.basename(typeof fileName === "string" ? fileName.trim() : "");
  const cleaned = base.replace(/[^A-Za-z0-9._ -]+/g, "_").replace(/^\.+/, "");
  if (!cleaned) return "3D-Craftsman-model.3mf";
  return /\.(?:3mf|stl)$/i.test(cleaned) ? cleaned : `${cleaned}.3mf`;
}

async function writeSlicerExportFile(exportDir, fileName, bytes, maxKept = 20) {
  await fsp.mkdir(exportDir, { recursive: true });
  const safeName = sanitizeExportFileName(fileName);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const ext = path.extname(safeName);
  const stem = safeName.slice(0, -ext.length) || "model";
  const targetPath = path.join(exportDir, `${stem}-${stamp}${ext}`);
  const buffer = bytes instanceof Uint8Array
    ? bytes
    : Buffer.isBuffer(bytes)
      ? bytes
      : new Uint8Array(bytes || []);
  await fsp.writeFile(targetPath, buffer);

  try {
    const entries = await fsp.readdir(exportDir, { withFileTypes: true });
    const files = await Promise.all(
      entries
        .filter((entry) => entry.isFile() && /\.(?:3mf|stl)$/i.test(entry.name))
        .map(async (entry) => {
          const full = path.join(exportDir, entry.name);
          const stat = await fsp.stat(full).catch(() => null);
          return stat ? { full, mtimeMs: stat.mtimeMs } : null;
        }),
    );
    const valid = files.filter(Boolean).sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const stale of valid.slice(maxKept)) {
      await fsp.unlink(stale.full).catch(() => undefined);
    }
  } catch {
    // Cleanup failure should never fail the slicer launch
  }

  return targetPath;
}

module.exports = {
  SLICER_SPECS,
  detectSlicers,
  resolveSlicerTarget,
  buildSlicerLaunchCommand,
  cleanChildEnv,
  sanitizeExportFileName,
  writeSlicerExportFile,
};
