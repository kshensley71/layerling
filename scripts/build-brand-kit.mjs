import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { zipSync } from "fflate";
import { findChromium } from "./find-chromium.mjs";

/*
 * Erzeugt die herunterladbaren Marken-Dateien (Wortmarken-SVGs, transparente PNGs
 * und das Komplettpaket layerling-brand-kit.zip) direkt aus layerling-logo.svg.
 * Aufruf: node scripts/build-brand-kit.mjs
 */

const repositoryRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const assetsDir = resolve(repositoryRoot, "apps/web/public/assets/layerling");

const browser = findChromium(["CHROME_PATH"]);
if (!browser) {
  console.error("[brand-kit] Kein Chromium/Edge gefunden. Pfad ueber CHROME_PATH setzen.");
  process.exit(1);
}

const logoSvgPath = join(assetsDir, "layerling-logo.svg");
const logoSvg = readFileSync(logoSvgPath, "utf8");
const innerMatch = /<svg\b[^>]*>([\s\S]*?)<\/svg>/i.exec(logoSvg);
if (!innerMatch) {
  console.error(`[brand-kit] Ungueltiges SVG in ${logoSvgPath}.`);
  process.exit(1);
}
const strippedInner = innerMatch[1].replace(/<title>[\s\S]*?<\/title>/gi, "").trim();
const defsMatch = /<defs>([\s\S]*?)<\/defs>/i.exec(strippedInner);
const defsContent = defsMatch ? defsMatch[1].trim() : "";
const markBody = strippedInner.replace(/<defs>[\s\S]*?<\/defs>/i, "").trim();
if (!markBody) {
  console.error(`[brand-kit] Kein Marken-Inhalt in ${logoSvgPath} gefunden.`);
  process.exit(1);
}

function buildWordmarkSvg(textColor) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 435 80" width="435" height="80" role="img" aria-label="3D Craftsman">
  <title>3D Craftsman</title>
  ${defsContent ? `<defs>\n    ${defsContent}\n  </defs>` : ""}
  <g transform="translate(8 8)">
    ${markBody}
  </g>
  <text x="84" y="55" font-family="'Avenir Next', Avenir, 'Segoe UI', 'Helvetica Neue', Arial, sans-serif" font-weight="800" letter-spacing="-1.4"><tspan font-size="48" fill="${textColor}">3D Craftsman</tspan></text>
</svg>
`;
}

const wordmarkLightSvg = buildWordmarkSvg("#231a11");
const wordmarkDarkSvg = buildWordmarkSvg("#fafaf9");

writeFileSync(join(assetsDir, "layerling-wordmark-light.svg"), wordmarkLightSvg, "utf8");
writeFileSync(join(assetsDir, "layerling-wordmark-dark.svg"), wordmarkDarkSvg, "utf8");

function renderTransparentPng(svgContent, width, height, outPath) {
  const work = mkdtempSync(join(tmpdir(), "layerling-brand-"));
  try {
    const htmlPath = join(work, "render.html");
    const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  html, body {
    margin: 0;
    padding: 0;
    width: ${width}px;
    height: ${height}px;
    background: transparent;
    overflow: hidden;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  svg {
    width: ${width}px;
    height: ${height}px;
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
        "--default-background-color=00000000",
        `--user-data-dir=${join(work, "profile")}`,
        `--window-size=${width},${height}`,
        `--screenshot=${outPath}`,
        pathToFileURL(htmlPath).href,
      ],
      { stdio: "pipe" },
    );
    if (res.status !== 0 || !existsSync(outPath)) {
      console.error(`[brand-kit] Screenshot fehlgeschlagen fuer ${outPath}:`, res.stderr?.toString());
      process.exit(res.status ?? 1);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

renderTransparentPng(logoSvg, 512, 512, join(assetsDir, "layerling-logo-512.png"));
renderTransparentPng(logoSvg, 1024, 1024, join(assetsDir, "layerling-logo-1024.png"));
renderTransparentPng(wordmarkLightSvg, 1740, 320, join(assetsDir, "layerling-wordmark-light.png"));
renderTransparentPng(wordmarkDarkSvg, 1740, 320, join(assetsDir, "layerling-wordmark-dark.png"));

const readmeTxt = `3D Craftsman Brand Kit
======================

Included files:
- layerling-logo.svg            Icon mark (vector, transparent background)
- layerling-logo-512.png        Icon mark (512x512 PNG, transparent)
- layerling-logo-1024.png       Icon mark (1024x1024 PNG, transparent)
- layerling-wordmark-light.svg  Icon + "3D Craftsman" for light backgrounds (vector)
- layerling-wordmark-light.png  Icon + "3D Craftsman" for light backgrounds (1740x320 PNG)
- layerling-wordmark-dark.svg   Icon + "3D Craftsman" for dark backgrounds (vector)
- layerling-wordmark-dark.png   Icon + "3D Craftsman" for dark backgrounds (1740x320 PNG)
- layerling-icon-512.png        App icon on solid dark tile (512x512 PNG)

Brand colors:
- Top face (sky blue):   #bae6fd -> #38bdf8
- Left face (azure):     #3b82f6 -> #1d4ed8
- Right face (navy):     #1e40af -> #172554
- Grid tile (dark):      #13203b -> #091124
- Wordmark (light bg):   #231a11
- Wordmark (dark bg):    #fafaf9

Usage:
You are welcome to use these logos in articles, videos, tutorials, forum posts,
or project pages referring to 3D Craftsman (https://layerling.com). Please do not
alter the proportions or suggest official endorsement.
`;

const zipEntries = {
  "layerling-logo.svg": readFileSync(join(assetsDir, "layerling-logo.svg")),
  "layerling-logo-512.png": readFileSync(join(assetsDir, "layerling-logo-512.png")),
  "layerling-logo-1024.png": readFileSync(join(assetsDir, "layerling-logo-1024.png")),
  "layerling-wordmark-light.svg": readFileSync(join(assetsDir, "layerling-wordmark-light.svg")),
  "layerling-wordmark-light.png": readFileSync(join(assetsDir, "layerling-wordmark-light.png")),
  "layerling-wordmark-dark.svg": readFileSync(join(assetsDir, "layerling-wordmark-dark.svg")),
  "layerling-wordmark-dark.png": readFileSync(join(assetsDir, "layerling-wordmark-dark.png")),
  "layerling-icon-512.png": readFileSync(join(assetsDir, "layerling-icon-512.png")),
  "README.txt": Buffer.from(readmeTxt, "utf8"),
};

const zipped = zipSync(zipEntries, { level: 9 });
writeFileSync(join(assetsDir, "layerling-brand-kit.zip"), zipped);
console.log("[brand-kit] Fertig:", Object.keys(zipEntries).length, "Dateien in layerling-brand-kit.zip (", zipped.length, "Bytes)");
