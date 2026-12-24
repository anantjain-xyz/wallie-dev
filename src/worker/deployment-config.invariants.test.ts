import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { cloudflareEnvSchema } from "@/env/cloudflare";

type Settings = { define?: Record<string, string>; vars?: Record<string, string> };

const root = resolve(import.meta.dirname, "../..");
/** Every Wrangler config in the repository with each of its environments. */
const deployments = execFileSync("git", ["ls-files", "*wrangler*"], { cwd: root, encoding: "utf8" })
  .split("\n")
  .filter((path) => /(?:^|\/)wrangler[^/]*\.(?:jsonc?|toml)$/.test(path))
  .flatMap((path) => {
    if (path.endsWith(".toml")) throw new Error(`Read ${path} here too.`);
    const { config, error } = ts.parseConfigFileTextToJson(
      path,
      readFileSync(join(root, path), "utf8"),
    ) as { config?: Settings & { env?: Record<string, Settings> }; error?: unknown };
    if (!config || error) throw new Error(`Cannot parse ${path}.`);
    // Wrangler environments do not inherit define or vars.
    return [
      { name: path, settings: config },
      ...Object.entries(config.env ?? {}).map(([name, settings]) => ({
        name: `${path} (${name})`,
        settings,
      })),
    ];
  });

describe("Worker deployment configs", () => {
  // Fix: a0fc9bc0 (#966)
  it("give bundled SDKs an import.meta.url that createRequire accepts, in every config and environment", () => {
    expect(deployments.length).toBeGreaterThan(0);
    for (const { name, settings } of deployments) {
      const defined = settings.define?.["import.meta.url"];
      // Without a define, workerd leaves import.meta.url undefined.
      const url = (defined === undefined ? undefined : JSON.parse(defined)) as string;
      expect(() => createRequire(url), name).not.toThrow();
      expect(url, name).toMatch(/^file:\/\//);
    }
  });

  // Fix: d4c28423 (#1037)
  it("give an attempt no longer than the hour the connected E2B Hobby plan allows, in every config and environment", () => {
    expect(deployments.length).toBeGreaterThan(0);
    for (const { name, settings } of deployments) {
      const { WORKER_JOB_TIMEOUT_MS } = cloudflareEnvSchema.parse(settings.vars ?? {});
      expect(WORKER_JOB_TIMEOUT_MS, name).toBeLessThanOrEqual(60 * 60_000);
    }
  });
});
