"use strict";

const fs = require("node:fs");
const path = require("node:path");

const APP_SCHEME = "app";
const APP_HOST = "3d-builder";
const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".cjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".xml": "application/xml; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".zip": "application/zip",
  ".stl": "model/stl",
  ".3mf": "model/3mf",
};

function mimeTypeForPath(filePath) {
  return MIME_TYPES[path.extname(filePath).toLowerCase()] || "application/octet-stream";
}

/**
 * Resolves an `app://3d-builder/...` request URL to a concrete file path inside `webRoot`.
 * Returns `null` if the URL escapes `webRoot`, targets another host, or does not exist.
 */
function resolveAppAssetPath(webRoot, requestUrl) {
  let parsed;
  try {
    parsed = new URL(requestUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== `${APP_SCHEME}:` || parsed.hostname !== APP_HOST) return null;

  let pathname;
  try {
    pathname = decodeURIComponent(parsed.pathname);
  } catch {
    return null;
  }

  const normalizedRoot = path.resolve(webRoot);
  const relative = pathname.replace(/^\/+/, "");
  const candidates = [];
  if (!relative) {
    candidates.push(path.join(normalizedRoot, "index.html"));
  } else {
    const exact = path.resolve(normalizedRoot, relative);
    candidates.push(exact);
    candidates.push(path.join(exact, "index.html"));
    if (!path.extname(exact)) {
      candidates.push(`${exact}.html`);
    }
  }

  for (const candidate of candidates) {
    const rel = path.relative(normalizedRoot, candidate);
    if (rel.startsWith("..") || path.isAbsolute(rel)) continue;
    try {
      const stat = fs.statSync(candidate);
      if (stat.isFile()) return candidate;
    } catch {
      // Try next candidate
    }
  }
  return null;
}

module.exports = {
  APP_SCHEME,
  APP_HOST,
  APP_ORIGIN,
  mimeTypeForPath,
  resolveAppAssetPath,
};
