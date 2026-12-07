import { describe, expect, it } from "vitest";

import {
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

  it("draws a high-contrast rounded badge with the count", () => {
    const svg = buildBadgedWallieFaviconSvg("12");
    expect(svg).toContain('viewBox="0 0 512 512"');
    expect(svg).toContain('fill="#FFFFFF"');
    expect(svg).toContain('stroke="#1D2027"');
    expect(svg).toContain('fill="#111827"');
    expect(svg).toContain('font-weight="800"');
    expect(svg).toContain('rx="54"');
    expect(svg).toContain(">12</text>");
  });

  it("expands the badge for two and three character labels", () => {
    const width = (label: string) =>
      Number(/<rect x="\d+" y="\d+" width="(\d+)"/.exec(buildBadgedWallieFaviconSvg(label))?.[1]);
    expect(width("3")).toBeLessThan(width("33"));
    expect(width("33")).toBeLessThan(width("99+"));
  });

  it("falls back to an SVG data URL without a canvas and memoizes renders", async () => {
    const first = renderBadgedFaviconDataUrl("7");
    const second = renderBadgedFaviconDataUrl("7");
    expect(first).toBe(second);
    await expect(first).resolves.toMatch(/^data:image\/svg\+xml;charset=utf-8,/);
    expect(decodeURIComponent((await first).split(",")[1])).toContain(">7</text>");
  });
});
