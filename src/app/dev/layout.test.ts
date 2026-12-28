import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import DevLayout from "./layout";

beforeEach(() => {
  vi.stubEnv("WALLIE_DEPLOY_ENV", undefined);
  vi.stubEnv("VERCEL_ENV", undefined);
  vi.stubEnv("NODE_ENV", "production");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("development fixture access", () => {
  it("returns not found on a production server without Vercel metadata", () => {
    expect(() => DevLayout({ children: "fixture" })).toThrow("NEXT_HTTP_ERROR_FALLBACK;404");
  });

  it("keeps Vercel previews accessible with NODE_ENV=production", () => {
    vi.stubEnv("VERCEL_ENV", "preview");

    expect(DevLayout({ children: "fixture" })).toBe("fixture");
  });
});
