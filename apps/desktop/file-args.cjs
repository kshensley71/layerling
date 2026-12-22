"use strict";

const fs = require("node:fs");
const path = require("node:path");

const LAUNCHABLE_EXTENSIONS = new Set([
  ".lyl",
  ".skf",
  ".stl",
  ".3mf",
  ".obj",
  ".step",
  ".stp",
  ".svg",
]);

function isLaunchableFile(filePath) {
  return LAUNCHABLE_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

/**
 * Extracts existing launchable 3D/design file paths from Electron argv.
 */
function extractLaunchFiles(argv, workingDirectory = process.cwd(), isPackaged = true) {
  const args = argv.slice(isPackaged ? 1 : 2);
  const files = [];
  for (const arg of args) {
    if (!arg || arg.startsWith("-")) continue;
    const resolved = path.isAbsolute(arg) ? arg : path.resolve(workingDirectory, arg);
    if (!isLaunchableFile(resolved)) continue;
    try {
      if (fs.statSync(resolved).isFile()) files.push(resolved);
    } catch {
      // Ignore nonexistent paths
    }
  }
  return files;
}

module.exports = {
  LAUNCHABLE_EXTENSIONS,
  isLaunchableFile,
  extractLaunchFiles,
};
