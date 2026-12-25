import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { SupabaseClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { encryptSecretValue } from "@/lib/secrets/crypto";
import type { Database } from "@/lib/supabase/database.types";

import {
  loadWorkspaceRunEnvironment,
  renderRunEnvironmentFile,
  RUN_ENVIRONMENT_LOADER,
} from "./run-environment";

let directory: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "wallie-run-env-invariants-"));
  vi.stubEnv("WALLIE_ENCRYPTION_KEY", "0123456789abcdef".repeat(4));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(directory, { force: true, recursive: true });
});

type Saved = { workspace_id: string; key: string; value: string };

/** The workspace_secrets table as the loader reads it. */
function adminWith(saved: Saved[]) {
  const rows = saved.map(({ value, ...row }) => ({
    ...row,
    encrypted_value: encryptSecretValue(value),
  }));
  return {
    from: () => ({
      select: () => ({
        eq: async (column: "workspace_id", wanted: string) => ({
          data: rows.filter((row) => row[column] === wanted),
          error: null,
        }),
      }),
    }),
  } as unknown as SupabaseClient<Database>;
}

/** The environment a run's command starts with, read back from a real shell. */
function startedWith(file: string): Map<string, string> {
  const path = join(directory, "env");
  writeFileSync(path, file, { mode: 0o600 });
  const { status, stdout } = spawnSync(
    "bash",
    ["--noprofile", "--norc", "-c", RUN_ENVIRONMENT_LOADER, "wallie-run-env", path, "env", "-0"],
    { encoding: "utf8", env: { NODE_ENV: "test", PATH: process.env.PATH } },
  );
  expect(status).toBe(0);
  return new Map(
    stdout
      .split("\0")
      .filter(Boolean)
      .map((entry) => [entry.slice(0, entry.indexOf("=")), entry.slice(entry.indexOf("=") + 1)]),
  );
}

// Names a project's own code reads, and names that Wallie documents it withholds from runs.
const projectName = fc.oneof(
  fc.constantFrom("DATABASE_URL", "STRIPE_SECRET", "PORT", "SENTRY_DSN"),
  fc.stringMatching(/^APP_[A-Z0-9_]{1,12}$/),
);
const withheldName = fc.constantFrom("LINEAR_API_KEY", "PATH", "OPENAI_API_KEY", "GITHUB_TOKEN");
const value = fc.oneof(
  fc
    .string({ minLength: 1, maxLength: 40, unit: "grapheme" })
    .filter((text) => !text.includes("\0") && text.isWellFormed()),
  fc.constantFrom('it\'s "quoted" $HOME `id`', "line one\nline two", "3000", " spaced "),
);
/** Names bash sets itself in every shell, so a value saved under one can never arrive. */
const shellNames = spawnSync("bash", ["--noprofile", "--norc", "-c", "compgen -v"], {
  encoding: "utf8",
  env: { NODE_ENV: "test", PATH: process.env.PATH },
})
  .stdout.split("\n")
  .filter((name) => name && name !== "NODE_ENV");
const secrets = (name: fc.Arbitrary<string>, limits: { minLength?: number; maxLength: number }) =>
  fc.uniqueArray(fc.record({ key: name, value }), { ...limits, selector: ({ key }) => key });

describe("workspace secrets in a run", () => {
  // Fix: c4568d1c (#1264)
  it("each reach the run's commands with their exact value, or are reported as withheld", async () => {
    await fc.assert(
      fc.asyncProperty(
        secrets(projectName, { minLength: 1, maxLength: 5 }),
        secrets(withheldName, { maxLength: 3 }),
        secrets(projectName, { maxLength: 3 }),
        async (project, withheld, elsewhere) => {
          const environment = await loadWorkspaceRunEnvironment({
            admin: adminWith([
              ...[...project, ...withheld].map((row) => ({ ...row, workspace_id: "ours" })),
              ...elsewhere.map((row) => ({ ...row, workspace_id: "theirs" })),
            ]),
            workspaceId: "ours",
          });
          const started = startedWith(renderRunEnvironmentFile(environment));

          const saved = project.map(({ key, value: text }) => [key, text]);
          expect(saved.map(([key]) => [key, started.get(key!)])).toEqual(saved);
          expect(environment.reserved).toEqual(withheld.map(({ key }) => key).sort());
          // Another workspace may have saved the same name, but adds none of its own.
          expect([...environment.names].sort()).toEqual(project.map(({ key }) => key).sort());
          for (const { key } of elsewhere)
            expect(started.get(key)).toBe(project.find((row) => row.key === key)?.value);
          for (const { key, value: text } of withheld) expect(started.get(key)).not.toBe(text);
        },
      ),
      { numRuns: 60 },
    );
  });

  it("are reported as withheld under every name the shell sets itself", async () => {
    expect(shellNames).toEqual(expect.arrayContaining(["RANDOM", "SECONDS", "UID"]));
    const environment = await loadWorkspaceRunEnvironment({
      admin: adminWith(shellNames.map((key) => ({ key, value: "saved", workspace_id: "ours" }))),
      workspaceId: "ours",
    });
    expect(environment.names).toEqual([]);
    expect(environment.reserved).toEqual([...shellNames].sort());
  });
});
