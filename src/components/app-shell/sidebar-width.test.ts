import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

import {
  clampSidebarWidth,
  parseSidebarWidth,
  SIDEBAR_WIDTH_CSS_VAR,
  SIDEBAR_WIDTH_DEFAULT,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN,
  SIDEBAR_WIDTH_STORAGE_KEY,
  sidebarWidthBootstrapScript,
} from "@/components/app-shell/sidebar-width";

describe("sidebar width limits", () => {
  it("keeps the rail's original 16.5rem as the default, inside the limits", () => {
    expect(SIDEBAR_WIDTH_DEFAULT).toBe(264);
    expect(SIDEBAR_WIDTH_MIN).toBeLessThan(SIDEBAR_WIDTH_DEFAULT);
    expect(SIDEBAR_WIDTH_MAX).toBeGreaterThan(SIDEBAR_WIDTH_DEFAULT);
  });

  it.each([
    [264, 264],
    [200, 200],
    [400, 400],
    [199, 200],
    [-50, 200],
    [401, 400],
    [10_000, 400],
    [300.6, 301],
    [Number.NaN, 264],
    [Number.POSITIVE_INFINITY, 264],
  ])("clamps %s to %s", (width, expected) => {
    expect(clampSidebarWidth(width)).toBe(expected);
  });

  it.each([
    ["300", 300],
    ["200", 200],
    ["150", 200],
    ["99999", 400],
  ])("parses %j as %s", (raw, expected) => {
    expect(parseSidebarWidth(raw)).toBe(expected);
  });

  it.each([null, undefined, "", "wide", "300px", "30.5", "-300", " 300", "NaN", "1e3", "999999"])(
    "rejects %j",
    (raw) => {
      expect(parseSidebarWidth(raw)).toBeNull();
    },
  );
});

/** Runs the first-paint script against a fake `<html>` and storage. */
function runBootstrap(stored: string | null, { storageBlocked = false } = {}) {
  const properties = new Map<string, string>();
  runInNewContext(sidebarWidthBootstrapScript, {
    document: {
      documentElement: {
        style: { setProperty: (name: string, value: string) => properties.set(name, value) },
      },
    },
    window: {
      localStorage: {
        getItem: (key: string) => {
          if (storageBlocked) throw new Error("blocked");
          return key === SIDEBAR_WIDTH_STORAGE_KEY ? stored : null;
        },
      },
    },
  });
  return Object.fromEntries(properties);
}

describe("first-paint sidebar width", () => {
  it.each([
    ["320", "320px"],
    ["200", "200px"],
    ["120", "200px"],
    ["4000", "400px"],
  ])("paints a stored %j as %s", (stored, painted) => {
    expect(runBootstrap(stored)).toEqual({ [SIDEBAR_WIDTH_CSS_VAR]: painted });
  });

  it.each([null, "", "wide", "300px", "NaN", "-1"])(
    "leaves the default width for %j",
    (stored) => {
      expect(runBootstrap(stored)).toEqual({});
    },
  );

  it("leaves the default width when storage throws", () => {
    expect(() => runBootstrap("320", { storageBlocked: true })).not.toThrow();
    expect(runBootstrap("320", { storageBlocked: true })).toEqual({});
  });

  it("agrees with the client parser on every stored value it paints", () => {
    for (const stored of ["0", "199", "200", "264", "333", "400", "401", "12345"]) {
      expect(runBootstrap(stored)[SIDEBAR_WIDTH_CSS_VAR]).toBe(`${parseSidebarWidth(stored)}px`);
    }
  });
});
