import { describe, expect, it } from "vitest";

import { getDeploymentEnvironment, isProductionDeploy } from "@/env/deploy";

const names = ["production", "preview", "development"];
const blanks = [undefined, "", "  "];
const typos = ["prod", "Production", "staging", "production,preview"];

describe("deployment environment", () => {
  // Fix: bb2aa88d (#473)
  it("is production for every NODE_ENV=production host that neither setting names otherwise, and an unknown WALLIE_DEPLOY_ENV is refused", () => {
    for (const explicit of [...blanks, ...names, ...names.map((name) => ` ${name} `), ...typos]) {
      for (const vercel of [...blanks, ...names, ...typos]) {
        for (const node of [undefined, "", "production", "development", "test"]) {
          const env = { NODE_ENV: node, VERCEL_ENV: vercel, WALLIE_DEPLOY_ENV: explicit };
          const label = JSON.stringify(env);
          if (typos.includes(explicit!)) {
            expect(() => isProductionDeploy(env), label).toThrow("WALLIE_DEPLOY_ENV");
            continue;
          }
          const expected =
            explicit?.trim() ||
            (names.includes(vercel!) ? vercel : node === "production" ? node : "development");
          expect(isProductionDeploy(env), label).toBe(expected === "production");
          expect(getDeploymentEnvironment(env), label).toBe(expected);
        }
      }
    }
  });
});
