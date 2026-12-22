import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
// @ts-expect-error -- plain ESM helper script
import { findChromium } from "../../scripts/find-chromium.mjs";

/*
 * Renders the brand PNG icons and favicon.ico directly from layerling-icon.svg
 * using headless Chromium so gradients, clip-paths, and anti-aliased edges match
 * the SVG source identically. Run via: npm run icons:brand
 */

const BRAND = "apps/web/public/assets/layerling";

/**
 * Packs PNG images into a multi-resolution ICO file (16, 32, 48 px).
 */
function encodeIco(images: { size: number; png: Buffer }[]) {
  const directory = Buffer.alloc(6 + images.length * 16);
  directory.writeUInt16LE(0, 0);
  directory.writeUInt16LE(1, 2);
  directory.writeUInt16LE(images.length, 4);
  let offset = directory.length;
  images.forEach((image, index) => {
    const entry = 6 + index * 16;
    directory[entry] = image.size >= 256 ? 0 : image.size;
    directory[entry + 1] = image.size >= 256 ? 0 : image.size;
    directory.writeUInt16LE(1, entry + 4);
    directory.writeUInt16LE(32, entry + 6);
    directory.writeUInt32LE(image.png.length, entry + 8);
    directory.writeUInt32LE(offset, entry + 12);
    offset += image.png.length;
  });
  return Buffer.concat([directory, ...images.map((image) => image.png)]);
}

function renderSvgToPng(browser: string, svgContent: string, size: number, transparent: boolean): Buffer {
  const work = mkdtempSync(join(tmpdir(), "3d-builder-icon-"));
  try {
    const htmlPath = join(work, "icon.html");
    const outPath = join(work, "icon.png");
    const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  html, body {
    margin: 0;
    padding: 0;
    width: ${size}px;
    height: ${size}px;
    background: ${transparent ? "transparent" : "#091124"};
    overflow: hidden;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  svg {
    width: ${size}px;
    height: ${size}px;
    display: block;
  }
</style>
</head>
<body>${svgContent}</body>
</html>`;
    writeFileSync(htmlPath, html, "utf8");
    const res = spawnSync(
      browser,
      [
        "--headless=new",
        "--disable-gpu",
        "--disable-extensions",
        "--no-first-run",
        "--disable-component-update",
        "--disable-background-networking",
        "--hide-scrollbars",
        "--force-device-scale-factor=1",
        ...(transparent ? ["--default-background-color=00000000"] : []),
        `--user-data-dir=${join(work, "profile")}`,
        `--window-size=${size},${size}`,
        `--screenshot=${outPath}`,
        pathToFileURL(htmlPath).href,
      ],
      { stdio: "pipe" },
    );
    expect(res.status, `Chromium failed: ${res.stderr?.toString()}`).toBe(0);
    expect(existsSync(outPath), `Screenshot missing at ${outPath}`).toBe(true);
    return readFileSync(outPath);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * Full-bleed variant for Apple Touch Icon and Android maskable icons:
 * removes rounded tile corners and border, and scales the inner cube group to `scale`.
 */
function fullBleedVariant(iconSvg: string, scale: number): string {
  return iconSvg
    .replace(/\srx="15"/g, ' rx="0"')
    .replace(/<rect x="0\.75"[^>]*\/>\n?/g, "")
    .replace(/scale\(0\.84\)/, `scale(${scale})`);
}

describe("Marken-Symbole", () => {
  it("zeichnet sie aus dem SVG", () => {
    const browser = findChromium(["CHROME_PATH"]);
    expect(browser, "Chromium/Chrome not found; set CHROME_PATH").toBeTruthy();

    const iconSvg = readFileSync(`${BRAND}/layerling-icon.svg`, "utf8");
    expect(iconSvg).toContain('viewBox="0 0 64 64"');

    // iOS home-screen icon: full-bleed square tile (iOS applies its own mask)
    writeFileSync(`${BRAND}/apple-touch-icon.png`, renderSvgToPng(browser, fullBleedVariant(iconSvg, 0.78), 180, false));

    // Web manifest & Linux desktop icons: as designed with rounded tile
    writeFileSync(`${BRAND}/layerling-icon-192.png`, renderSvgToPng(browser, iconSvg, 192, true));
    writeFileSync(`${BRAND}/layerling-icon-512.png`, renderSvgToPng(browser, iconSvg, 512, true));

    // Android maskable icon: full-bleed tile with generous safe-zone margin
    writeFileSync(`${BRAND}/layerling-icon-maskable-512.png`, renderSvgToPng(browser, fullBleedVariant(iconSvg, 0.60), 512, false));

    // Multi-size favicon.ico
    const icoImages = [16, 32, 48].map((size) => ({
      size,
      png: renderSvgToPng(browser, iconSvg, size, true),
    }));
    writeFileSync("apps/web/public/favicon.ico", encodeIco(icoImages));
  });
});
