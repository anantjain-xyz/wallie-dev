import fc from "fast-check";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DeviceAuthWorld, type ConnectionState } from "@/lib/codex/device-auth.fixtures";
import { SANDBOX_PROVIDER_IDS } from "@/lib/sandbox/types";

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
  stopSandboxById: (...args: Parameters<DeviceAuthWorld["provider"]["stopSandboxById"]>) =>
    world().provider.stopSandboxById(...args),
}));

import { DELETE, GET } from "./route";

beforeEach(() => {
  vi.stubEnv("WALLIE_ENCRYPTION_KEY", "codex-callback-invariants-key");
  vi.stubEnv("CODEX_DEVICE_AUTH_MODE", "vercel");
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

/** A waiting sign-in in workspace-a, whose saved connections are now in the given states. */
const waitingFlow = fc.record({
  defaultProvider: fc.constantFrom(...SANDBOX_PROVIDER_IDS),
  provider: fc.constantFrom(...SANDBOX_PROVIDER_IDS),
  states: fc.record({
    daytona: connectionState(),
    e2b: connectionState(),
    vercel: connectionState(),
  }),
  status: fc.constantFrom("starting", "prompted"),
});

function connectionState() {
  return fc.constantFrom<ConnectionState>(
    "connected",
    "error",
    "missing",
    "undecryptable",
    "unreadable",
  );
}

function open(input: typeof waitingFlow extends fc.Arbitrary<infer T> ? T : never) {
  const next = new DeviceAuthWorld();
  current.world = next;
  next.setActiveProvider("workspace-a", input.defaultProvider);
  for (const provider of SANDBOX_PROVIDER_IDS) {
    next.setConnection("workspace-a", provider, input.states[provider]);
  }
  const row = next.addRunningFlow({
    sandbox_provider: input.provider,
    status: input.status,
    workspace_id: "workspace-a",
  });
  const request = new NextRequest(
    `http://localhost/auth/callback/codex?flowId=${row.id}&workspaceId=workspace-a`,
    { headers: { accept: "application/json" } },
  );
  return { next, request, row };
}

describe("an open ChatGPT sign-in whose workspace connections changed", () => {
  // Fix: 709a7ddf (#1256)
  it("can always be canceled, whatever state the saved connections are in", async () => {
    await fc.assert(
      fc.asyncProperty(waitingFlow, async (input) => {
        const { next, request, row } = open(input);
        const response = await DELETE(request);
        expect([response.status, await response.json()]).toEqual([200, { canceled: true }]);
        expect(next.flow(row.id)?.status).toBe("canceled");
      }),
      { numRuns: 200 },
    );
  });

  // Fix: 709a7ddf (#1256)
  it("can always be polled: it is still waiting, or its own connection is gone and it failed", async () => {
    await fc.assert(
      fc.asyncProperty(waitingFlow, async (input) => {
        const { request } = open(input);
        const response = await GET(request);
        const reachable = ["connected", "error"].includes(input.states[input.provider]);
        expect([response.status, (await response.json()).status]).toEqual([
          200,
          reachable ? input.status : "error",
        ]);
      }),
      { numRuns: 200 },
    );
  });
});
