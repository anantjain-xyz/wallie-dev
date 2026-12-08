import { describe, expect, it } from "vitest";

import {
  badgedFaviconSvgDataUrl,
  buildBadgedWallieFaviconSvg,
  formatFaviconBadgeCount,
  renderBadgedFaviconDataUrl,
} from "./inbox-favicon";

describe("Inbox favicon rendering", () => {
  it.each([
    [0, "0"],
    [1, "1"],
    [42, "42"],
    [99, "99"],
    [100, "99+"],
    [1234, "99+"],
  ])("formats %i as %s", (total, label) => {
    expect(formatFaviconBadgeCount(total)).toBe(label);
  });

  it("draws an unoutlined rounded badge with the count", () => {
    const svg = buildBadgedWallieFaviconSvg("12");
    expect(svg).toContain('width="512"');
    expect(svg).toContain('height="512"');
    expect(svg).toContain('viewBox="0 0 512 512"');
    expect(svg).toMatch(/<rect [^>]*rx="72" fill="#FFFFFF" \/>/);
    expect(svg).toContain('fill="#111827"');
    expect(svg).toContain('font-weight="800"');
    expect(svg).toContain('dominant-baseline="central"');
    expect(svg).toContain(">12</text>");
  });

  it("exposes a synchronous SVG data URL for the immediate badge", () => {
    const url = badgedFaviconSvgDataUrl("3");
    expect(url).toMatch(/^data:image\/svg\+xml;charset=utf-8,/);
    expect(decodeURIComponent(url.split(",")[1])).toContain(">3</text>");
  });

  it("sizes the badge to stay flush inside the 512x512 canvas and expands for wider labels", () => {
    const badge = (label: string) => {
      const svg = buildBadgedWallieFaviconSvg(label);
      const rect =
        /<rect x="(\d+)" y="(\d+)" width="(\d+)" height="(\d+)" rx="\d+" fill="#FFFFFF"/.exec(svg);
      const fontSize = Number(/font-size="(\d+)"/.exec(svg)?.[1]);
      expect(rect).not.toBeNull();
      const [, x, y, width, height] = rect!.map(Number);
      return { fontSize, height, width, x, y };
    };

    const one = badge("3");
    const two = badge("33");
    const three = badge("99+");

    // A single-digit badge matches Gmail's 16x18 Retina tab badge (256x288 at 512px).
    expect(one.width).toBe(256);
    expect(one.height).toBe(288);
    expect(one.width).toBeLessThan(two.width);
    expect(two.width).toBeLessThan(three.width);
    expect(one.fontSize).toBeGreaterThan(two.fontSize);
    expect(two.fontSize).toBeGreaterThan(three.fontSize);

    for (const box of [one, two, three]) {
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBe(512);
      expect(box.y + box.height).toBe(512);
    }
  });

  it("falls back to an SVG data URL without a canvas and memoizes renders", async () => {
    const first = renderBadgedFaviconDataUrl("7");
    const second = renderBadgedFaviconDataUrl("7");
    expect(first).toBe(second);
    await expect(first).resolves.toMatch(/^data:image\/svg\+xml;charset=utf-8,/);
    expect(decodeURIComponent((await first).split(",")[1])).toContain(">7</text>");
  });
});
