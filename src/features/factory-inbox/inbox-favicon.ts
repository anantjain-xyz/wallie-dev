const FAVICON_SIZE = 64;
const rendered = new Map<string, Promise<string>>();

const WALLIE_MARK = `
  <path fill="#1D2027" d="M68 170H56c-22.091 0-40 17.909-40 40v92c0 22.091 17.909 40 40 40h12v-172ZM444 170h12c22.091 0 40 17.909 40 40v92c0 22.091-17.909 40-40 40h-12v-172Z" />
  <rect width="376" height="336" x="68" y="88" fill="#1D2027" rx="108" />
  <rect width="248" height="208" x="132" y="152" fill="#fff" rx="72" />
  <circle cx="204" cy="244" r="26" fill="#1D2027" />
  <circle cx="308" cy="244" r="26" fill="#1D2027" />
  <path stroke="#1D2027" stroke-linecap="round" stroke-width="32" d="M204 296c13.333 16 30.667 24 52 24s38.667-8 52-24" />
`;

export function formatFaviconBadgeCount(total: number): string {
  const value = Number.isFinite(total) ? Math.max(0, Math.floor(total)) : 0;
  return value >= 100 ? "99+" : String(value);
}

const BADGE_RADIUS = 72;
const BADGE_HEIGHT = 288;
// Nudge the mark into its unused top margin so the larger badge matches Gmail's
// proportions without covering Wallie's eyes.
const BADGED_MARK_TRANSFORM = "translate(-14 -74) scale(0.88)";

function badgeGeometry(label: string) {
  // The single-digit box matches Gmail's 16x18 Retina tab badge (256x288 at
  // 512px) and stays aligned to whole pixels when rasterized at 64x64 and 32x32.
  const width = label.length >= 3 ? 416 : label.length === 2 ? 336 : 256;
  const height = BADGE_HEIGHT;
  const x = 512 - width;
  const y = 512 - height;
  const fontSize = label.length >= 3 ? 184 : label.length === 2 ? 228 : 280;
  return { fontSize, height, width, x, y };
}

export function buildBadgedWallieFaviconSvg(label: string) {
  const { fontSize, height, width, x, y } = badgeGeometry(label);
  const centerX = x + width / 2;
  const centerY = y + height / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512" fill="none">
  <title>Wallie</title>
  <mask id="badge-cutout" maskUnits="userSpaceOnUse" x="0" y="0" width="512" height="512">
    <rect width="512" height="512" fill="#FFFFFF" />
    <rect x="${x}" y="${y}" width="${width}" height="${height}" rx="${BADGE_RADIUS}" fill="#000000" />
  </mask>
  <g mask="url(#badge-cutout)"><g transform="${BADGED_MARK_TRANSFORM}">${WALLIE_MARK}</g></g>
  <text x="${centerX}" y="${centerY}" fill="#111827" font-family="Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="${fontSize}" font-weight="800" text-anchor="middle" dominant-baseline="central">${label}</text>
</svg>`;
}

function svgDataUrl(svg: string) {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/**
 * Immediate, synchronous favicon payload. Rasterizing to PNG is nicer across
 * browsers but must never gate the badge: the SVG data URL is applied first and
 * swapped for the PNG once (and if) the canvas render resolves.
 */
export function badgedFaviconSvgDataUrl(label: string) {
  return svgDataUrl(buildBadgedWallieFaviconSvg(label));
}

async function rasterize(svg: string) {
  if (typeof document === "undefined" || typeof Image === "undefined") {
    return svgDataUrl(svg);
  }
  const source = svgDataUrl(svg);
  const image = new Image();
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error("Could not rasterize the favicon."));
    image.src = source;
  });
  await image.decode?.();
  const canvas = document.createElement("canvas");
  canvas.width = FAVICON_SIZE;
  canvas.height = FAVICON_SIZE;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Could not open a favicon canvas.");
  context.drawImage(image, 0, 0, FAVICON_SIZE, FAVICON_SIZE);
  return canvas.toDataURL("image/png");
}

export function renderBadgedFaviconDataUrl(label: string): Promise<string> {
  const cached = rendered.get(label);
  if (cached) return cached;
  const svg = buildBadgedWallieFaviconSvg(label);
  const pending = rasterize(svg).catch(() => svgDataUrl(svg));
  rendered.set(label, pending);
  return pending;
}
