import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  accountFor,
  DeviceAuthWorld,
  type ConnectionState,
} from "@/lib/codex/device-auth.fixtures";
import type { SandboxProvider } from "@/lib/sandbox/types";

const current = vi.hoisted(() => ({ world: null as unknown }));
const world = () => current.world as DeviceAuthWorld;

vi.mock("@vercel/sandbox", () => ({ Sandbox: {} }));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: () => world().admin }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => ({}) }));
vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull: async () => ({ id: "user-1" }) }));
vi.mock("@/lib/auth", async () => ({
  ...(await vi.importActual<typeof import("@/lib/auth")>("@/lib/auth")),
  resolveAuthenticatedSettingsPath: async () => "/settings",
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

const PROVIDERS: SandboxProvider[] = ["vercel", "e2b", "daytona"];
const STATES: ConnectionState[] = ["connected", "error", "missing"];

const ENABLED_SETS = Array.from({ length: 2 ** PROVIDERS.length - 1 }, (_, index) =>
  PROVIDERS.filter((_provider, bit) => (index + 1) & (1 << bit)),
);

/** Every default provider, set of enabled providers and state of the three saved connections. */
const WORKSPACES = PROVIDERS.flatMap((defaultProvider) =>
  ENABLED_SETS.flatMap((enabled) =>
    STATES.flatMap((vercel) =>
      STATES.flatMap((e2b) =>
        STATES.map((daytona) => {
          const states = { daytona, e2b, vercel };
          const usable = enabled.filter((provider) => states[provider] === "connected");
          return { defaultProvider, enabled, states, usable };
        }),
      ),
    ),
  ),
);

async function signIn({ defaultProvider, enabled, states }: (typeof WORKSPACES)[number]) {
  vi.stubEnv("WALLIE_ENABLED_SANDBOX_PROVIDERS", enabled.join(","));
  const next = new DeviceAuthWorld();
  current.world = next;
  next.setActiveProvider("workspace-a", defaultProvider);
  for (const provider of PROVIDERS) {
    next.setConnection("workspace-a", provider, states[provider]);
    next.setConnection("workspace-b", provider, "connected");
  }
  const response = await GET(
    new NextRequest("http://localhost/auth/codex?workspaceId=workspace-a", {
      headers: { accept: "application/json" },
    }),
  );
  return { accounts: next.providerCalls.map((call) => call.account), status: response.status };
}

beforeEach(() => {
  vi.stubEnv("WALLIE_ENCRYPTION_KEY", "codex-route-invariants-key");
  vi.stubEnv("CODEX_DEVICE_AUTH_MODE", "vercel");
});

describe("starting ChatGPT sign-in for a workspace", () => {
  // Fix: 709a7ddf (#1256)
  it("works for every mix of connections with an enabled connected one, on the default or else the first", async () => {
    expect(WORKSPACES).toHaveLength(3 * 7 * 27);
    const wrong = [];
    for (const workspace of WORKSPACES) {
      const { defaultProvider, usable } = workspace;
      const provider = usable.includes(defaultProvider) ? defaultProvider : usable[0];
      if (!provider) continue;
      const { accounts, status } = await signIn(workspace);
      const expected = accountFor("workspace-a", provider);
      if (status !== 202 || accounts[0] !== expected) wrong.push({ accounts, status, workspace });
    }
    expect(wrong).toEqual([]);
  });

  // Fix: 1dc1e5fd (#186)
  it("only ever uses that workspace's accounts, and no sandbox at all when none is connected", async () => {
    const wrong = [];
    for (const workspace of WORKSPACES) {
      const usable = workspace.usable.map((provider) => accountFor("workspace-a", provider));
      const { accounts, status } = await signIn(workspace);
      const foreign = accounts.filter((account) => !usable.includes(account));
      if (foreign.length > 0 || status !== (usable.length > 0 ? 202 : 400)) {
        wrong.push({ foreign, status, workspace });
      }
    }
    expect(wrong).toEqual([]);
  });
});
