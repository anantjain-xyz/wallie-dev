// Generates the static social/icon assets committed to public/.
//
// Run with: node scripts/generate-og-assets.mjs
//
// We render once at author time (rather than via a runtime route) so the
// social card and icons are plain static files — the most reliable shape for
// link-unfurlers and validators (opengraph.xyz, Slack, X, Discord), which just
// fetch the URL with no function execution. Re-run this script whenever the
// brand mark, tagline, or palette changes.

import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import React from "react";
// next/og's Node entry bundles a default font (Geist), so no font fetch is needed.
import { ImageResponse } from "next/dist/compiled/@vercel/og/index.node.js";

import { siteConfig } from "../src/lib/site-config.ts";

const here = dirname(fileURLToPath(import.meta.url));
const publicDir = join(here, "..", "public");
const appDir = join(here, "..", "src", "app");

// Palette mirrors src/app/globals.css.
const COLORS = {
  background: "#f5f5f2",
  surface: "#ffffff",
  foreground: "#23231f",
  muted: "#54534e",
  border: "#e6e5ec",
};

// The social card's Liquid Glass look: the ambient field of globals.css, a little stronger so it
// survives small previews, under one frosted panel.
const AMBIENT = [
  "radial-gradient(circle at 4% -10%, rgba(129,120,255,0.5) 0%, rgba(129,120,255,0) 56%)",
  "radial-gradient(circle at 100% 6%, rgba(255,170,120,0.46) 0%, rgba(255,170,120,0) 50%)",
  "radial-gradient(circle at 62% 112%, rgba(70,200,180,0.42) 0%, rgba(70,200,180,0) 52%)",
].join(", ");
const PANEL_SHADOW = "0 2px 4px rgba(35,35,31,0.04), 0 18px 48px rgba(60,52,130,0.12)";

const h = React.createElement;

const logoBytes = await readFile(join(publicDir, "wallie-mark.svg"));
const logoSrc = `data:image/svg+xml;base64,${logoBytes.toString("base64")}`;

async function render(element, { width, height }) {
  const response = new ImageResponse(element, { width, height });
  return Buffer.from(await response.arrayBuffer());
}

// A white rounded tile holding the robot mark — reused across card + icons.
function logoTile({ size, radius, padding, shadow }) {
  return h(
    "div",
    {
      style: {
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        width: size,
        height: size,
        background: COLORS.surface,
        borderRadius: radius,
        border: `1px solid ${COLORS.border}`,
        ...(shadow
          ? { boxShadow: "0 2px 4px rgba(35,35,31,0.05), 0 14px 34px rgba(60,52,130,0.14)" }
          : {}),
      },
    },
    h("img", {
      src: logoSrc,
      width: size - padding * 2,
      height: size - padding * 2,
    }),
  );
}

function stagePill(label) {
  return h(
    "div",
    {
      style: {
        display: "flex",
        alignItems: "center",
        padding: "10px 24px",
        borderRadius: 999,
        border: "1px solid rgba(35,35,31,0.10)",
        background: "rgba(255,255,255,0.85)",
        boxShadow: "0 1px 2px rgba(35,35,31,0.05), 0 6px 16px rgba(35,35,31,0.06)",
        color: COLORS.foreground,
        fontSize: 28,
        fontWeight: 600,
      },
    },
    label,
  );
}

// ---- 1200x630 social card ----
const ogCard = h(
  "div",
  {
    style: {
      display: "flex",
      width: "100%",
      height: "100%",
      padding: 40,
      backgroundColor: COLORS.background,
      backgroundImage: AMBIENT,
    },
  },
  h(
    "div",
    {
      style: {
        display: "flex",
        flexDirection: "column",
        width: "100%",
        height: "100%",
        padding: "48px 52px 44px",
        borderRadius: 44,
        border: "1px solid rgba(255,255,255,0.95)",
        background: "rgba(255,255,255,0.62)",
        boxShadow: PANEL_SHADOW,
      },
    },
    // header: mark + wordmark
    h(
      "div",
      { style: { display: "flex", alignItems: "center", gap: 36 } },
      logoTile({ size: 168, radius: 36, padding: 18, shadow: true }),
      h(
        "div",
        {
          style: {
            display: "flex",
            fontSize: 112,
            fontWeight: 700,
            color: COLORS.foreground,
            letterSpacing: "-0.03em",
          },
        },
        siteConfig.name,
      ),
    ),
    // tagline
    h(
      "div",
      {
        style: {
          display: "flex",
          marginTop: 48,
          fontSize: 52,
          lineHeight: 1.2,
          color: COLORS.foreground,
          maxWidth: 900,
        },
      },
      `${siteConfig.tagline}.`,
    ),
    // footer: stages + domain
    h(
      "div",
      {
        style: {
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          marginTop: "auto",
        },
      },
      h("div", { style: { display: "flex", gap: 16 } }, stagePill("plan"), stagePill("build")),
      h(
        "div",
        { style: { display: "flex", fontSize: 32, fontWeight: 600, color: COLORS.muted } },
        "wallie.dev",
      ),
    ),
  ),
);

// ---- icon (white tile + robot), used at multiple sizes ----
function iconElement(size) {
  return h(
    "div",
    {
      style: {
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        width: "100%",
        height: "100%",
        background: COLORS.surface,
      },
    },
    h("img", {
      src: logoSrc,
      width: Math.round(size * 0.82),
      height: Math.round(size * 0.82),
    }),
  );
}

function markElement(size, scale = 1) {
  const markSize = Math.round(size * scale);

  return h(
    "div",
    {
      style: {
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        width: "100%",
        height: "100%",
      },
    },
    h("img", { src: logoSrc, width: markSize, height: markSize }),
  );
}

function encodeIco(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);

  const directory = Buffer.alloc(images.length * 16);
  let offset = header.length + directory.length;

  images.forEach(({ png, size }, index) => {
    const entryOffset = index * 16;
    directory.writeUInt8(size >= 256 ? 0 : size, entryOffset);
    directory.writeUInt8(size >= 256 ? 0 : size, entryOffset + 1);
    directory.writeUInt8(0, entryOffset + 2);
    directory.writeUInt8(0, entryOffset + 3);
    directory.writeUInt16LE(1, entryOffset + 4);
    directory.writeUInt16LE(32, entryOffset + 6);
    directory.writeUInt32LE(png.length, entryOffset + 8);
    directory.writeUInt32LE(offset, entryOffset + 12);
    offset += png.length;
  });

  return Buffer.concat([header, directory, ...images.map(({ png }) => png)]);
}

const assets = [
  { file: "og-image.png", element: ogCard, width: 1200, height: 630 },
  { file: "apple-touch-icon.png", element: iconElement(180), width: 180, height: 180 },
  { file: "icon-192.png", element: iconElement(192), width: 192, height: 192 },
  { file: "icon-512.png", element: iconElement(512), width: 512, height: 512 },
];

for (const { file, element, width, height } of assets) {
  const png = await render(element, { width, height });
  await writeFile(join(publicDir, file), png);
  console.log(`wrote public/${file} (${width}x${height}, ${png.length} bytes)`);
}

const faviconImages = await Promise.all(
  [16, 32, 48, 64].map(async (size) => ({
    png: await render(markElement(size, 0.94), { width: size, height: size }),
    size,
  })),
);
const favicon = encodeIco(faviconImages);
await writeFile(join(appDir, "favicon.ico"), favicon);
console.log(`wrote src/app/favicon.ico (16/32/48/64px, ${favicon.length} bytes)`);
