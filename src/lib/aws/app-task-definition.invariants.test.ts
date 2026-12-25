import fc from "fast-check";
import { describe, expect, it } from "vitest";

const { taskDefinition } = (await import(
  new URL("../../../scripts/prepare-aws-app-task-definition.mjs", import.meta.url).href
)) as {
  taskDefinition: (
    manifest: unknown,
    component: string,
  ) => { containerDefinitions: { environment: { name: string; value: string }[] }[] };
};

const account = "123456789012";
const region = "us-west-2";

function manifest(supabaseUrl: string) {
  const secret = (component: string) => ({
    arn: `arn:aws:secretsmanager:${region}:${account}:secret:/wallie/staging/${component}/runtime-AbC123`,
    versionId: "a".repeat(32),
  });
  return {
    account,
    existingWallieSupabaseUrl: "https://production-project.supabase.co",
    images: { web: `sha256:${"a".repeat(64)}`, worker: `sha256:${"b".repeat(64)}` },
    publicConfig: {
      NEXT_PUBLIC_APP_URL: "https://staging.wallie.dev",
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_staging_public",
      NEXT_PUBLIC_SUPABASE_URL: supabaseUrl,
    },
    region,
    runtimeSecrets: { web: secret("web"), worker: secret("worker") },
    schemaVersion: 1,
  };
}

const label = fc.stringMatching(/^[a-z](?:[a-z0-9]{0,18}[a-z0-9])?$/);
const labels = (minLength: number) => fc.array(label, { maxLength: 3, minLength });

describe("self-hosted staging task definitions", () => {
  // Fix: e59148b0 (#515)
  it("reject every origin at or below supabase.co and accept every other domain, lookalikes included", () => {
    fc.assert(
      fc.property(
        fc.oneof(
          labels(0).map((names) => ({ hosted: true, host: [...names, "supabase.co"].join(".") })),
          fc
            .tuple(
              labels(0),
              label,
              fc.constantFrom("supabase.co", "supabase.com", "supabase.co.example.com"),
            )
            .map(([names, prefix, base]) => ({
              hosted: false,
              host: [...names, base === "supabase.co" ? `${prefix}${base}` : base].join("."),
            })),
          labels(1).map((names) => ({ hosted: false, host: [...names, "example.dev"].join(".") })),
        ),
        fc.constantFrom("web", "worker"),
        ({ host, hosted }, component) => {
          const render = () => taskDefinition(manifest(`https://${host}`), component);
          if (hosted) {
            expect(render).toThrow();
          } else {
            expect(render().containerDefinitions[0].environment).toContainEqual({
              name: "NEXT_PUBLIC_SUPABASE_URL",
              value: `https://${host}`,
            });
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});
