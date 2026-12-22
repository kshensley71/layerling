"use strict";

const fs = require("node:fs");
const path = require("node:path");

function isSafeChildName(name) {
  if (typeof name !== "string" || !name) return false;
  if (name === "." || name === "..") return false;
  if (name.includes("/") || name.includes("\\") || name.includes("\0")) return false;
  return path.basename(name) === name;
}

function readBackupFolderConfig(configFile) {
  try {
    const parsed = JSON.parse(fs.readFileSync(configFile, "utf8"));
    if (parsed && typeof parsed.path === "string" && parsed.path.trim()) {
      return path.resolve(parsed.path);
    }
  } catch {
    // Missing or unreadable config
  }
  return null;
}

function writeBackupFolderConfig(configFile, dirPath) {
  if (!dirPath) {
    try {
      fs.unlinkSync(configFile);
    } catch {
      // Already absent
    }
    return null;
  }
  const resolved = path.resolve(dirPath);
  fs.mkdirSync(path.dirname(configFile), { recursive: true });
  fs.writeFileSync(configFile, JSON.stringify({ path: resolved }, null, 2), "utf8");
  return { path: resolved, name: path.basename(resolved) || resolved };
}

function resolveExistingBackupDir(configFile) {
  const dirPath = readBackupFolderConfig(configFile);
  if (!dirPath) return null;
  try {
    if (fs.statSync(dirPath).isDirectory()) {
      return { path: dirPath, name: path.basename(dirPath) || dirPath };
    }
  } catch {
    // Temporarily unavailable or removed on disk; keep config intact for removable drives
  }
  return null;
}

function suggestBackupFolderDefaultPath(suggestedName, baseDirs, fallbackDir) {
  if (isSafeChildName(suggestedName)) {
    for (const base of baseDirs) {
      if (typeof base !== "string" || !base) continue;
      const candidate = path.join(base, suggestedName);
      try {
        if (fs.statSync(candidate).isDirectory()) return candidate;
      } catch {
        // Try next candidate
      }
    }
  }
  return fallbackDir;
}

function resolveBackupChildPath(backupDir, fileName) {
  if (typeof backupDir !== "string" || !backupDir) {
    throw new Error("Backup folder is not configured");
  }
  if (!isSafeChildName(fileName)) {
    throw new Error("Invalid backup file name");
  }
  const root = path.resolve(backupDir);
  const resolved = path.resolve(root, fileName);
  if (path.dirname(resolved) !== root) {
    throw new Error("Invalid backup file path");
  }
  return resolved;
}

module.exports = {
  isSafeChildName,
  readBackupFolderConfig,
  writeBackupFolderConfig,
  resolveExistingBackupDir,
  suggestBackupFolderDefaultPath,
  resolveBackupChildPath,
};
