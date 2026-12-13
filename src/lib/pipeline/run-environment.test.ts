import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeSandbox } from "@/lib/sandbox/fake";
import { encryptSecretValue } from "@/lib/secrets/crypto";
import type { Database } from "@/lib/supabase/database.types";

import {
  loadWorkspaceRunEnvironment,
  renderRunEnvironmentFile,
  RUN_ENVIRONMENT_LOADER,
  RunEnvironmentUnavailableError,
  StagedRunEnvironment,
  withRunEnvironment,
  type RunEnvironment,
} from "./run-environment";

const key = "0123456789abcdef".repeat(4);

function environment(entries: Array<[string, string]>): RunEnvironment {
  return {
    entries,
    names: entries.map(([n]) => n),
    reserved: [],
    values: entries.map(([, v]) => v),
  };
}

function adminWith(result: { data: unknown; error: unknown }) {
  const filters: Array<[string, unknown]> = [];
  const admin = {
    from: vi.fn((table: string) => {
      expect(table).toBe("workspace_secrets");
      return {
        select: (columns: string) => {
          expect(columns).toBe("key, encrypted_value");
          return {
            eq: (column: string, value: unknown) => {
              filters.push([column, value]);
              const pending = Promise.resolve(result);
              return Object.assign(pending, { abortSignal: () => pending });
            },
          };
        },
      };
    }),
  } as unknown as SupabaseClient<Database>;
  return { admin, filters };
}

beforeEach(() => vi.stubEnv("WALLIE_ENCRYPTION_KEY", key));
afterEach(() => vi.unstubAllEnvs());

describe("loadWorkspaceRunEnvironment", () => {
  it("decrypts only the session workspace's secrets and withholds reserved names", async () => {
    const { admin, filters } = adminWith({
      data: [
        { key: "STRIPE_SECRET", encrypted_value: encryptSecretValue("sk_test_stripe_1") },
        { key: "DATABASE_URL", encrypted_value: encryptSecretValue("postgres://db/dev") },
        { key: "PORT", encrypted_value: encryptSecretValue("3000") },
        { key: "LINEAR_API_KEY", encrypted_value: "not-even-decrypted" },
        { key: "PATH", encrypted_value: "not-even-decrypted" },
        { key: "OPENAI_API_KEY", encrypted_value: "not-even-decrypted" },
      ],
      error: null,
    });

    const loaded = await loadWorkspaceRunEnvironment({ admin, workspaceId: "workspace-1" });

    expect(filters).toEqual([["workspace_id", "workspace-1"]]);
    expect(loaded.names).toEqual(["DATABASE_URL", "PORT", "STRIPE_SECRET"]);
    expect(loaded.entries).toContainEqual(["PORT", "3000"]);
    // Short configuration values are passed but not redacted everywhere.
    expect(loaded.values).toEqual(["postgres://db/dev", "sk_test_stripe_1"]);
    expect(loaded.reserved).toEqual(["LINEAR_API_KEY", "OPENAI_API_KEY", "PATH"]);
  });

  it("fails with a fixed message on a read or decryption error", async () => {
    const readFailure = adminWith({ data: null, error: { message: "boom secret-ish detail" } });
    await expect(
      loadWorkspaceRunEnvironment({ admin: readFailure.admin, workspaceId: "w" }),
    ).rejects.toThrow(new RunEnvironmentUnavailableError());

    const corrupt = adminWith({
      data: [{ key: "TOKEN_VALUE", encrypted_value: "v2.corrupt.payload.tag" }],
      error: null,
    });
    const error = await loadWorkspaceRunEnvironment({
      admin: corrupt.admin,
      workspaceId: "w",
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RunEnvironmentUnavailableError);
    expect((error as Error).cause).toBeUndefined();
  });
});

describe("renderRunEnvironmentFile and the loader", () => {
  let directory: string;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "wallie-run-env-unit-"));
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  function run(file: string, env: Record<string, string>, script: string) {
    return spawnSync(
      "bash",
      [
        "--noprofile",
        "--norc",
        "-c",
        RUN_ENVIRONMENT_LOADER,
        "wallie-run-env",
        file,
        "bash",
        "-c",
        script,
      ],
      {
        encoding: "utf8",
        env: { NODE_ENV: "test", PATH: process.env.PATH ?? "/usr/bin:/bin", ...env },
      },
    );
  }

  it("delivers exact values and never overrides a variable the command already has", async () => {
    const tricky = `it's "quoted" $HOME \`id\`\nsecond line`;
    const file = join(directory, "env");
    await writeFile(
      file,
      renderRunEnvironmentFile(
        environment([
          ["APP_SECRET", tricky],
          ["SET_BY_WALLIE", "from-secret"],
          ["EMPTY_BY_WALLIE", "from-secret"],
        ]),
      ),
      { mode: 0o600 },
    );

    const result = run(
      file,
      { SET_BY_WALLIE: "wallie", EMPTY_BY_WALLIE: "" },
      'printf "%s|%s|%s" "$APP_SECRET" "$SET_BY_WALLIE" "${EMPTY_BY_WALLIE-unset}"',
    );

    expect(result.status).toBe(0);
    expect(result.stdout).toBe(`${tricky}|wallie|`);
    expect(result.stderr).toBe("");
  });

  it("does not trace values even when the inherited shell options enable xtrace", async () => {
    const file = join(directory, "env");
    await writeFile(
      file,
      renderRunEnvironmentFile(environment([["APP_SECRET", "trace-me-not-1"]])),
    );

    const result = run(file, { SHELLOPTS: "xtrace" }, "true");

    expect(result.status).toBe(0);
    expect(result.stderr).not.toContain("trace-me-not-1");
  });

  it("still runs the command when the file was already removed", () => {
    const result = run(join(directory, "missing"), {}, "printf ok");
    expect(result.stdout).toBe("ok");
  });

  it("refuses to render a reserved or malformed name", () => {
    expect(() => renderRunEnvironmentFile(environment([["PATH", "/tmp/evil"]]))).toThrow(
      RunEnvironmentUnavailableError,
    );
    expect(() => renderRunEnvironmentFile(environment([["A;rm -rf /", "x"]]))).toThrow(
      RunEnvironmentUnavailableError,
    );
  });
});

describe("StagedRunEnvironment", () => {
  it("writes an owner-only file at a fresh path per stage and removes every one", async () => {
    const sandbox = new FakeSandbox("stage-unit");
    const staged = new StagedRunEnvironment(sandbox, environment([["APP_SECRET", "value-123456"]]));

    const first = await staged.stage();
    const second = await staged.stage();

    expect(first).not.toBe(second);
    for (const path of [first, second]) {
      expect(path).toMatch(/^\/tmp\/wallie-run-env-[0-9a-f-]{36}\/env$/);
      expect(sandbox.files.get(path)?.mode).toBe(0o600);
    }
    expect(sandbox.calls.filter((call) => call.cmd === "mkdir")).toEqual([
      expect.objectContaining({ args: ["-m", "700", "--", first.slice(0, -4)] }),
      expect.objectContaining({ args: ["-m", "700", "--", second.slice(0, -4)] }),
    ]);
    expect(JSON.stringify(sandbox.calls)).not.toContain("value-123456");

    await expect(staged.cleanup()).resolves.toBe(true);
    expect(sandbox.calls.at(-1)).toMatchObject({
      cmd: "rm",
      args: ["-rf", "--", first.slice(0, -4), second.slice(0, -4)],
    });
  });

  it("hides provider write errors, which may echo the payload", async () => {
    const sandbox = new FakeSandbox("stage-write-failure");
    vi.spyOn(sandbox, "writeFile").mockRejectedValueOnce(new Error("upload failed: value-123456"));
    const staged = new StagedRunEnvironment(sandbox, environment([["APP_SECRET", "value-123456"]]));

    const error = await staged.stage().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(RunEnvironmentUnavailableError);
    expect(String((error as Error).message)).not.toContain("value-123456");
  });

  it("reports a failed cleanup without throwing", async () => {
    const sandbox = new FakeSandbox("stage-cleanup-failure");
    const staged = new StagedRunEnvironment(sandbox, environment([["APP_SECRET", "value"]]));
    await staged.stage();
    sandbox.scriptExec("rm", [], { exitCode: 1 });

    await expect(staged.cleanup()).resolves.toBe(false);
  });
});

describe("withRunEnvironment", () => {
  it("wraps every command with the loader and keeps the caller's options and handle identity", async () => {
    const sandbox = new FakeSandbox("wrap-unit");
    const wrapped = withRunEnvironment(sandbox, "/tmp/wallie-run-env-x/env");

    await wrapped.exec("codex", ["exec", "--json"], { cwd: "/repo", env: { CI: "1" } });

    expect(wrapped.id).toBe(sandbox.id);
    expect(wrapped.repoPath).toBe(sandbox.repoPath);
    expect(sandbox.calls.at(-1)).toEqual({
      cmd: "bash",
      args: [
        "--noprofile",
        "--norc",
        "-c",
        RUN_ENVIRONMENT_LOADER,
        "wallie-run-env",
        "/tmp/wallie-run-env-x/env",
        "codex",
        "exec",
        "--json",
      ],
      opts: { cwd: "/repo", env: { CI: "1" } },
    });
  });
});
