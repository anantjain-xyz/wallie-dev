import { describe, expect, it } from "vitest";

import type { WallieVercelSandboxConnectionStatus } from "@/features/wallie/types";
import { buildWallieBlockingReasons } from "@/features/wallie/utils";

describe("wallie blocking reasons", () => {
  // Fix: 83c53d0d (#1243)
  it("asks for any sandbox provider, naming none, whenever the default provider has no saved connection", () => {
    const defaults = [
      { provider: "vercel", providerLabel: "Vercel Sandbox" },
      { provider: "e2b", providerLabel: "E2B" },
      { provider: "daytona", providerLabel: "Daytona" },
      {},
    ] as const;
    for (const chosen of defaults) {
      for (const status of ["missing", "error", "connected"] as const) {
        for (const mode of ["code", "project"] as const) {
          for (const hasActiveRun of [false, true]) {
            const connection: WallieVercelSandboxConnectionStatus = {
              ...chosen,
              connected: status === "connected",
              lastValidationError: null,
              projectId: null,
              projectName: null,
              status,
              teamId: null,
            };
            const sandboxReasons = buildWallieBlockingReasons({
              hasActiveRun,
              mode,
              repository: null,
              vercelSandboxConnection: connection,
            }).filter(({ code }) => code.startsWith("sandbox_connection"));
            const input = JSON.stringify({ chosen, hasActiveRun, mode, status });
            expect(sandboxReasons, input).toHaveLength(status === "connected" ? 0 : 1);
            if (status !== "missing") continue;
            expect(sandboxReasons[0]!.message, input).toMatch(/^Connect a sandbox provider /u);
            expect(sandboxReasons[0]!.message, input).not.toMatch(/vercel|e2b|daytona/iu);
          }
        }
      }
    }
  });
});
