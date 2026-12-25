import fc from "fast-check";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DeviceAuthWorld } from "@/lib/codex/device-auth.fixtures";

const current = vi.hoisted(() => ({ user: null as { id: string } | null, world: null as unknown }));
const world = () => current.world as DeviceAuthWorld;

vi.mock("@vercel/sandbox", () => ({ Sandbox: {} }));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: () => world().admin }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => ({}) }));
vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull: async () => current.user }));
vi.mock("@/lib/auth", async () => ({
  ...(await vi.importActual<typeof import("@/lib/auth")>("@/lib/auth")),
  resolveAuthenticatedSettingsPath: async () => "/w/acme/settings",
}));
vi.mock("@/lib/workspaces/access", () => ({
  requireWorkspaceAccessById: async (id: string) => ({ context: { workspace: { id } }, ok: true }),
}));
vi.mock("@/lib/sandbox", () => ({
  attachDetachedSandbox: (
    ...args: Parameters<DeviceAuthWorld["provider"]["attachDetachedSandbox"]>
  ) => world().provider.attachDetachedSandbox(...args),
  createDetachedSandbox: (
    ...args: Parameters<DeviceAuthWorld["provider"]["createDetachedSandbox"]>
  ) => world().provider.createDetachedSandbox(...args),
  stopSandboxById: (...args: Parameters<DeviceAuthWorld["provider"]["stopSandboxById"]>) =>
    world().provider.stopSandboxById(...args),
}));

import { GET } from "./route";

beforeEach(() => {
  vi.stubEnv("WALLIE_ENCRYPTION_KEY", "codex-redirect-invariants-key");
  vi.stubEnv("CODEX_DEVICE_AUTH_MODE", "vercel");
});

/** Where a hosted, self-hosted or local Wallie runs. */
const origin = fc.oneof(
  fc.constantFrom("https://wallie.dev", "http://localhost:3000"),
  fc.domain().map((domain) => `https://${domain}`),
);
const next = fc.oneof(
  fc.constantFrom(null, "", "/w/acme/settings?tab=codex#provider-access", "//evil.example/x"),
  fc.webPath(),
  fc.webUrl({ withQueryParameters: true }),
  fc.string(),
);

describe("opening ChatGPT sign-in", () => {
  // Fix: 463233cf (#108)
  it("never sends the browser to another site, and never gives Wallie's own address as the callback", async () => {
    await fc.assert(
      fc.asyncProperty(
        origin,
        next,
        fc.boolean(),
        fc.constantFrom("text/html", "application/json", undefined),
        async (appOrigin, returnTo, signedIn, accept) => {
          vi.stubEnv("NEXT_PUBLIC_APP_URL", appOrigin);
          current.user = signedIn ? { id: "user-1" } : null;
          current.world = new DeviceAuthWorld();
          world().setActiveProvider("workspace-a", "vercel");
          world().setConnection("workspace-a", "vercel", "connected");
          const url = new URL("/auth/codex?workspaceId=workspace-a", appOrigin);
          if (returnTo !== null) url.searchParams.set("next", returnTo);

          const response = await GET(new NextRequest(url, { headers: accept ? { accept } : {} }));

          const asksForJson = accept === "application/json";
          expect(response.status).toBe(asksForJson ? (signedIn ? 202 : 401) : 303);
          const location = response.headers.get("location");
          expect(location === null).toBe(asksForJson);
          // OpenAI's public client accepts only a localhost callback, so a hosted one always fails.
          if (location) expect(new URL(location).origin).toBe(appOrigin);
          expect(`${location}${await response.text()}`).not.toContain("redirect_uri");
        },
      ),
      { numRuns: 150 },
    );
  });
});
