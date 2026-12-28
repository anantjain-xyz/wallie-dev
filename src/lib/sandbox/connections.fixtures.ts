import type { SandboxConnection, SandboxProvider } from "./types";

/** One synthetic connection for each sandbox provider. */
export const SANDBOX_CONNECTIONS = {
  daytona: { credentials: { apiKey: "daytona-key" }, provider: "daytona", revision: "daytona-1" },
  e2b: { credentials: { apiKey: "e2b-key" }, provider: "e2b", revision: "e2b-1" },
  vercel: {
    credentials: { projectId: "prj_1", teamId: "team_1", token: "vercel-token" },
    provider: "vercel",
    revision: "vercel-1",
  },
} satisfies { [Provider in SandboxProvider]: Extract<SandboxConnection, { provider: Provider }> };
