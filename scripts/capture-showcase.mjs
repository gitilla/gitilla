#!/usr/bin/env node
// Captures reproducible English showcase screenshots (Dark & Light) of the real Gitilla UI
// and generates the 1280x640 OpenGraph / GitHub Social Preview banner.
// Usage: node scripts/capture-showcase.mjs
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const outDir = join(root, "website", "assets", "screenshots");
const assetsDir = join(root, "website", "assets");
mkdirSync(outDir, { recursive: true });

const CHROME =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const PORT = 4179;
const BASE_URL = `http://127.0.0.1:${PORT}`;

const SCENES = ["graph", "staging", "workflows", "conflict", "gitlab"];
const THEMES = [
  { id: "gitilla", suffix: "dark" },
  { id: "github-light", suffix: "light" },
];

async function waitForServer(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // keep waiting
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for Vite dev server at ${url}`);
}

function captureUrl(url, outPath, { width = 1440, height = 900, scale = 2, budget = 4500 } = {}) {
  execFileSync(
    CHROME,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      "--hide-scrollbars",
      "--disable-background-networking",
      `--window-size=${width},${height}`,
      `--force-device-scale-factor=${scale}`,
      `--virtual-time-budget=${budget}`,
      `--screenshot=${outPath}`,
      url,
    ],
    { stdio: "pipe" },
  );
}

function optimizeImage(rawPng, finalPng, finalWebp, targetWidth = 1920) {
  // Resize 2880x1800 -> crisp 1920x1200 (1.33x Retina at desktop viewport) and strip metadata
  execFileSync("magick", [
    rawPng,
    "-strip",
    "-filter",
    "Lanczos",
    "-resize",
    `${targetWidth}x`,
    "-define",
    "png:compression-level=9",
    finalPng,
  ]);
  execFileSync("magick", [
    rawPng,
    "-strip",
    "-filter",
    "Lanczos",
    "-resize",
    `${targetWidth}x`,
    "-quality",
    "88",
    "-define",
    "webp:method=6",
    finalWebp,
  ]);
}

function buildOgImage() {
  const logoSvg = readFileSync(join(root, "public", "gitilla.svg"), "utf8");
  const logoDataUri = `data:image/svg+xml;base64,${Buffer.from(logoSvg).toString("base64")}`;
  const graphPngB64 = readFileSync(join(outDir, "graph-dark.png")).toString("base64");
  const fontB64 = readFileSync(
    join(root, "src", "assets", "fonts", "jetbrains-mono-400.ttf"),
  ).toString("base64");

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  @font-face {
    font-family: "JetBrains Mono";
    src: url("data:font/ttf;base64,${fontB64}") format("truetype");
    font-weight: 400;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 1280px;
    height: 640px;
    overflow: hidden;
    background: #1c1c1e;
    color: #ececec;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", system-ui, sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  .frame {
    position: relative;
    width: 1280px;
    height: 640px;
    display: flex;
    align-items: center;
    padding: 64px;
    background:
      radial-gradient(circle at 12% 18%, rgba(233, 162, 59, 0.08), transparent 45%),
      radial-gradient(circle at 26% 86%, rgba(87, 195, 164, 0.08), transparent 45%),
      #1c1c1e;
  }
  .left {
    width: 470px;
    flex-shrink: 0;
    padding-right: 36px;
    display: flex;
    flex-direction: column;
    gap: 24px;
    z-index: 2;
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 16px;
  }
  .brand img {
    width: 56px;
    height: 56px;
    border-radius: 13px;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
  }
  .brand-name {
    font-size: 38px;
    font-weight: 700;
    letter-spacing: -0.03em;
    color: #f5f5f7;
  }
  .tagline {
    font-size: 32px;
    line-height: 1.2;
    font-weight: 600;
    letter-spacing: -0.025em;
    color: #ececec;
  }
  .sub {
    font-size: 18px;
    line-height: 1.5;
    color: #98989d;
  }
  .meta {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 4px;
  }
  .pill {
    font-family: "JetBrains Mono", monospace;
    font-size: 13px;
    color: #d1d1d6;
    background: #232325;
    border: 1px solid #38383b;
    border-radius: 6px;
    padding: 6px 10px;
  }
  .lanes {
    display: flex;
    gap: 8px;
    margin-top: 6px;
  }
  .lane-dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
  }
  .right {
    position: absolute;
    right: -48px;
    top: 56px;
    width: 790px;
    height: 528px;
    border-radius: 12px;
    overflow: hidden;
    border: 1px solid #3c3c40;
    box-shadow: 0 28px 64px rgba(0, 0, 0, 0.65), 0 0 0 1px rgba(255, 255, 255, 0.04);
    background: #1c1c1e;
  }
  .right img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    object-position: left top;
    display: block;
  }
</style>
</head>
<body>
  <div class="frame">
    <div class="left">
      <div class="brand">
        <img src="${logoDataUri}" alt="Gitilla logo" />
        <span class="brand-name">Gitilla</span>
      </div>
      <div class="tagline">A desktop Git client for people who live in the commit graph.</div>
      <div class="sub">Line-level staging, side-by-side conflict resolution, reusable Git workflows, and GitLab pipelines.</div>
      <div class="meta">
        <span class="pill">macOS · Windows · Linux</span>
        <span class="pill">Tauri 2 + Rust</span>
        <span class="pill">Apache 2.0</span>
      </div>
      <div class="lanes" aria-hidden="true">
        <span class="lane-dot" style="background:#e9a23b"></span>
        <span class="lane-dot" style="background:#57c3a4"></span>
        <span class="lane-dot" style="background:#b28cf0"></span>
        <span class="lane-dot" style="background:#ec6e6a"></span>
        <span class="lane-dot" style="background:#5aa9e6"></span>
      </div>
    </div>
    <div class="right">
      <img src="data:image/png;base64,${graphPngB64}" alt="Gitilla commit graph" />
    </div>
  </div>
</body>
</html>`;

  const tmpHtml = join(tmpdir(), `gitilla-og-${Date.now()}.html`);
  const tmpPng = join(tmpdir(), `gitilla-og-${Date.now()}.png`);
  writeFileSync(tmpHtml, html, "utf8");
  try {
    captureUrl(`file://${tmpHtml}`, tmpPng, {
      width: 1280,
      height: 640,
      scale: 1,
      budget: 1500,
    });
    const finalOg = join(assetsDir, "og-image.png");
    execFileSync("magick", [tmpPng, "-strip", "-define", "png:compression-level=9", finalOg]);
    console.log("Generated website/assets/og-image.png");
  } finally {
    try {
      unlinkSync(tmpHtml);
    } catch {}
    try {
      unlinkSync(tmpPng);
    } catch {}
  }
}

async function main() {
  const viteBin = join(root, "node_modules", "vite", "bin", "vite.js");
  const vite = spawn(
    process.execPath,
    [viteBin, "--port", String(PORT), "--strictPort", "--host", "127.0.0.1"],
    { cwd: root, stdio: ["ignore", "pipe", "pipe"] },
  );
  let viteStderr = "";
  vite.stderr.on("data", (chunk) => {
    viteStderr += chunk.toString();
  });

  try {
    try {
      await waitForServer(`${BASE_URL}/tests/showcase-preview.html`);
    } catch (err) {
      if (viteStderr) console.error(viteStderr);
      throw err;
    }
    for (const scene of SCENES) {
      for (const theme of THEMES) {
        const url = `${BASE_URL}/tests/showcase-preview.html?scene=${scene}&theme=${theme.id}`;
        const rawPng = join(tmpdir(), `gitilla-raw-${scene}-${theme.suffix}-${Date.now()}.png`);
        const finalPng = join(outDir, `${scene}-${theme.suffix}.png`);
        const finalWebp = join(outDir, `${scene}-${theme.suffix}.webp`);
        console.log(`Capturing ${scene} (${theme.suffix})...`);
        captureUrl(url, rawPng, { width: 1440, height: 900, scale: 2, budget: 5000 });
        optimizeImage(rawPng, finalPng, finalWebp, 1920);
        try {
          unlinkSync(rawPng);
        } catch {}
      }
    }
    buildOgImage();
    console.log("All showcase assets generated successfully.");
  } finally {
    vite.kill("SIGTERM");
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
