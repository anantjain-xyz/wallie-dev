import { describe, expect, it } from "vitest";

import { getDeploymentEnvironment, isProductionDeploy } from "@/env/deploy";

const NODE_ENVS = [undefined, "production", "development", "test"];
const HOSTED = ["production", "preview", "development"];

describe("deployment environment", () => {
  // Fix: bdb3cc2f (#49)
  it("is the explicit setting, else what the platform reports, whatever NODE_ENV says, and is read from NODE_ENV only off the platform", () => {
    for (const NODE_ENV of NODE_ENVS)
      for (const VERCEL_ENV of [undefined, "", ...HOSTED])
        for (const WALLIE_DEPLOY_ENV of [undefined, "", "  ", ...HOSTED]) {
          const input = { NODE_ENV, VERCEL_ENV, WALLIE_DEPLOY_ENV };
          const expected =
            WALLIE_DEPLOY_ENV?.trim() ||
            VERCEL_ENV ||
            (NODE_ENV === "production" ? "production" : "development");
          const name = JSON.stringify(input);
          expect(getDeploymentEnvironment(input), name).toBe(expected);
          expect(isProductionDeploy(input), name).toBe(expected === "production");
        }
  });
});
