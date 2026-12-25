import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { verificationCheck } from "@/features/onboarding/fixtures";
import { SandboxCapabilitySection } from "@/features/settings/sandbox-capability-section";

describe("sandbox capability section", () => {
  // Fix: 64c6af30 (#303)
  it("asks for a sandbox provider without naming one exactly while none is connected, for every role and earlier check", () => {
    for (const sandboxConnected of [false, true]) {
      for (const canManage of [false, true]) {
        for (const provider of ["vercel", "e2b", "daytona", null] as const) {
          for (const status of ["running", "success", "error", null] as const) {
            const text = renderToStaticMarkup(
              <SandboxCapabilitySection
                canManage={canManage}
                initialCheck={status && { ...verificationCheck(status), sandboxProvider: provider }}
                repositories={[]}
                sandboxConnected={sandboxConnected}
                setFlashMessage={() => {}}
                workspaceId="00000000-0000-4000-8000-000000000001"
              />,
            ).replace(/<[^>]*>/gu, "\n");
            const asks = text
              .split("\n")
              .filter((line) => /^Connect .* before running/u.test(line));
            expect(asks, `${sandboxConnected} ${canManage} ${provider} ${status}`).toHaveLength(
              sandboxConnected ? 0 : 1,
            );
            for (const line of asks) expect(line).not.toMatch(/vercel|e2b|daytona/iu);
          }
        }
      }
    }
  });
});
