import { beforeEach, describe, expect, it, vi } from "vitest";

import { loadSettingsPageData } from "@/features/settings/data";
import { DeviceAuthWorld, type ConnectionState } from "@/lib/codex/device-auth.fixtures";
import type { SandboxProvider } from "@/lib/sandbox/types";

const current = vi.hoisted(() => ({ world: null as unknown }));
const world = () => current.world as DeviceAuthWorld;

vi.mock("@vercel/sandbox", () => ({ Sandbox: {} }));
vi.mock("@/features/onboarding/data", () => ({ createWorkspaceOnboardingSnapshot: vi.fn() }));
vi.mock("@/features/workspaces/authenticated-context", () => ({
  loadAuthenticatedWorkspaceContext: async () => ({
    currentMember: { id: "member-1", is_active: true, kind: "human", role: "member" },
    supabase: world().admin,
    user: { id: "user-1" },
    workspace: { avatar_path: null, id: "workspace-a", name: "Workspace", slug: "workspace-a" },
  }),
}));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: () => world().admin }));

const PROVIDERS: SandboxProvider[] = ["vercel", "e2b", "daytona"];
const STATES: ConnectionState[] = ["connected", "error", "missing"];
const ENABLED_SETS = Array.from({ length: 2 ** PROVIDERS.length - 1 }, (_, index) =>
  PROVIDERS.filter((_provider, bit) => (index + 1) & (1 << bit)),
);

beforeEach(() => {
  vi.stubEnv("WALLIE_ENCRYPTION_KEY", "0123456789abcdef".repeat(4));
  vi.spyOn(console, "info").mockImplementation(() => undefined);
});

async function sandboxReady(
  defaultProvider: SandboxProvider,
  enabled: SandboxProvider[],
  states: Record<SandboxProvider, ConnectionState>,
) {
  const next = new DeviceAuthWorld();
  current.world = next;
  vi.stubEnv("WALLIE_ENABLED_SANDBOX_PROVIDERS", enabled.join(","));
  next.setActiveProvider("workspace-a", defaultProvider);
  for (const provider of PROVIDERS) next.setConnection("workspace-a", provider, states[provider]);
  const loader = await loadSettingsPageData("workspace-a", "personal");
  return (await loader.personalProviderContext)?.sandboxReady;
}

describe("the personal settings page", () => {
  // Fix: 709a7ddf (#1256)
  it("reports a sandbox for ChatGPT sign-in exactly when some enabled provider is connected", async () => {
    const wrong = [];
    for (const defaultProvider of PROVIDERS) {
      for (const enabled of ENABLED_SETS) {
        for (const vercel of STATES) {
          for (const e2b of STATES) {
            for (const daytona of STATES) {
              const states = { daytona, e2b, vercel };
              const ready = await sandboxReady(defaultProvider, enabled, states);
              const expected = enabled.some((provider) => states[provider] === "connected");
              if (ready !== expected) wrong.push({ defaultProvider, enabled, ready, states });
            }
          }
        }
      }
    }
    expect(wrong).toEqual([]);
  });
});
