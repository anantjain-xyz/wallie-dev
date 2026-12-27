import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { isEncryptionKey } from "@/env/encryption-key";

// AWS responses here are deliberately minimal; no secret value is ever read back.
const script = fileURLToPath(
  new URL("../../../scripts/populate-aws-hosted-web-secret.mjs", import.meta.url),
);
const { awsCommand, hostedConfig, hostedPutRequest, populateHostedWebSecret } = await import(
  new URL(`file://${script}`).href
);
afterEach(() => vi.unstubAllEnvs());
const versionId = "a".repeat(32);
const origin = "https://production.supabase.co";
const existingOrigin = origin;
const arn =
  "arn:aws:secretsmanager:us-west-2:111614490109:secret:/wallie/staging/web/runtime-vDeDr4";

function fixture(populated = false) {
  const identity = { ARN: arn, Name: "/wallie/staging/web/runtime" };
  return {
    description: {
      ...identity,
      Description:
        "Wallie staging web runtime secret configuration; values managed outside Terraform.",
      Tags: Object.entries({
        Project: "Wallie",
        Environment: "staging",
        ManagedBy: "Terraform",
        WallieStack: "wallie-staging-application",
        Component: "runtime-secrets",
        Name: "/wallie/staging/web/runtime",
      }).map(([Key, Value]) => ({ Key, Value })),
      VersionIdsToStages: populated ? { [versionId]: ["AWSCURRENT"] } : {},
    },
    policy: identity,
    versions: {
      ...identity,
      Versions: populated ? [{ VersionId: versionId, VersionStages: ["AWSCURRENT"] }] : [],
    },
  };
}

describe("hosted Supabase web-only secret write", () => {
  it("requires an exact Cloud project origin and one version token", () => {
    expect(hostedConfig(versionId, origin, existingOrigin).secrets).toEqual({
      web: { arn, versionId },
    });
    for (const bad of [
      "http://production.supabase.co",
      "https://supabase.co",
      "https://production.supabase.co/path",
      "https://production.example.com",
    ])
      expect(() => hostedConfig(versionId, bad, existingOrigin)).toThrow();
    expect(() =>
      hostedConfig(versionId, "https://isolated-staging.supabase.co", existingOrigin),
    ).toThrow();
    expect(() => hostedConfig("AWSCURRENT", origin, existingOrigin)).toThrow();
  });

  it("constructs only web credentials and accepts the existing key encoding", () => {
    const config = hostedConfig(versionId, origin, existingOrigin);
    const request = hostedPutRequest(config, {
      supabaseSecretKey: "sb_secret_hosted-project",
      wallieEncryptionKey: "A".repeat(64),
    });
    expect(request.SecretId).toBe(arn);
    expect(request.SecretString).toBe(
      JSON.stringify({
        SUPABASE_SECRET_KEY: "sb_secret_hosted-project",
        WALLIE_ENCRYPTION_KEY: "A".repeat(64),
      }),
    );
    expect(
      hostedPutRequest(config, {
        supabaseSecretKey: "sb_secret_hosted-project",
        wallieEncryptionKey: "Z".repeat(43),
      }).SecretId,
    ).toBe(arn);
    expect(() =>
      hostedPutRequest(config, {
        supabaseSecretKey: "sb_publishable_public",
        wallieEncryptionKey: "A".repeat(64),
      }),
    ).toThrow();
  });

  it("accepts exactly the keys that the server environment accepts", () => {
    const config = hostedConfig(versionId, origin, existingOrigin);
    const key = fc
      .tuple(
        fc.uint8Array({ maxLength: 48, minLength: 1 }),
        fc.constantFrom<BufferEncoding>("hex", "base64", "base64url", "latin1"),
        fc.nat({ max: 64 }),
      )
      .map(([bytes, encoding, cut]) => {
        const text = Buffer.from(bytes).toString(encoding);
        return text.slice(0, Math.max(1, text.length - cut));
      });
    fc.assert(
      fc.property(key, (wallieEncryptionKey) => {
        const put = () =>
          hostedPutRequest(config, {
            supabaseSecretKey: "sb_secret_hosted-project",
            wallieEncryptionKey,
          });
        if (isEncryptionKey(wallieEncryptionKey)) expect(put().SecretId).toBe(arn);
        else expect(put).toThrow("reviewed contract");
      }),
      { examples: [["a".repeat(43)], ["a".repeat(63)], ["a".repeat(64)], ["Z".repeat(43)]] },
    );
  });

  it("refuses existing versions and writes only the exact web ARN via stdin", async () => {
    const config = hostedConfig(versionId, origin, existingOrigin);
    const calls: Array<{ action: string; args: string[]; input?: string }> = [];
    let populated = false;
    const call = (
      _config: unknown,
      service: string,
      action: string,
      args: string[] = [],
      input?: string,
    ) => {
      calls.push({ action, args, input });
      if (service === "sts")
        return { Account: "111614490109", Arn: "arn:aws:iam::111614490109:user/wallie-local" };
      expect(args).toContain(arn);
      if (action === "put-secret-value") {
        expect(args).toContain("file:///dev/stdin");
        expect(JSON.stringify(args)).not.toContain("sb_secret_hosted-project");
        expect(input).toContain("sb_secret_hosted-project");
        populated = true;
        return {
          ARN: arn,
          Name: "/wallie/staging/web/runtime",
          VersionId: versionId,
          VersionStages: ["AWSCURRENT"],
        };
      }
      const state = fixture(populated);
      if (action === "describe-secret") return state.description;
      if (action === "get-resource-policy") return state.policy;
      if (action === "list-secret-version-ids") return state.versions;
      throw new Error("Unexpected AWS call");
    };
    const reports: unknown[] = [];
    await populateHostedWebSecret(config, {
      call,
      prompt: async (readOrigin: string) => {
        expect(readOrigin).toBe(origin);
        return {
          supabaseSecretKey: "sb_secret_hosted-project",
          wallieEncryptionKey: "A".repeat(64),
        };
      },
      report: (value: unknown) => reports.push(value),
    });
    expect(calls.filter((item) => item.action === "put-secret-value")).toHaveLength(1);
    expect(reports).toEqual([{ secretArn: arn, versionId, status: "version-metadata-matched" }]);
    await expect(
      populateHostedWebSecret(config, {
        call,
        prompt: async () => {
          throw new Error("Should not prompt");
        },
        report: () => {},
      }),
    ).rejects.toThrow();
    expect(calls.filter((item) => item.action === "put-secret-value")).toHaveLength(1);
  });

  type Fixture = ReturnType<typeof fixture>;
  const readOnlyAws = (state: Fixture) =>
    vi.fn((_config: unknown, service: string, action: string) => {
      if (service === "sts")
        return { Account: "111614490109", Arn: "arn:aws:iam::111614490109:user/wallie-local" };
      if (action === "describe-secret") return state.description;
      if (action === "get-resource-policy") return state.policy;
      if (action === "list-secret-version-ids") return state.versions;
      throw new Error("synthetic write failure");
    });

  it.each<[string, (state: Fixture) => void]>([
    ["a foreign tag", (state) => (state.description.Tags[0].Value = "other")],
    ["a custom KMS key", (state) => Object.assign(state.description, { KmsKeyId: "custom-key" })],
    ["a resource policy", (state) => Object.assign(state.policy, { ResourcePolicy: "{}" })],
    ["an unread version page", (state) => Object.assign(state.versions, { NextToken: "more" })],
  ])("stops before prompting when the metadata has %s", async (_name, change) => {
    const state = structuredClone(fixture());
    change(state);
    const prompt = vi.fn();
    const call = readOnlyAws(state);
    await expect(
      populateHostedWebSecret(hostedConfig(versionId, origin, existingOrigin), {
        call,
        prompt,
        report: vi.fn(),
      }),
    ).rejects.toThrow("reviewed contract");
    expect(call).toHaveBeenCalledTimes(4);
    expect(prompt).not.toHaveBeenCalled();
  });

  it("never retries or reports an ambiguous write", async () => {
    const report = vi.fn();
    const call = readOnlyAws(fixture());
    await expect(
      populateHostedWebSecret(hostedConfig(versionId, origin, existingOrigin), {
        call,
        prompt: async () => ({
          supabaseSecretKey: "sb_secret_hosted-project",
          wallieEncryptionKey: "A".repeat(64),
        }),
        report,
      }),
    ).rejects.toThrow("synthetic write failure");
    expect(call.mock.calls.filter(([, , action]) => action === "put-secret-value")).toHaveLength(1);
    expect(report).not.toHaveBeenCalled();
  });

  it("rejects a tampered config before any AWS request", async () => {
    const config = hostedConfig(versionId, origin, existingOrigin);
    config.secrets.web.arn = arn.replace("/web/", "/worker/");
    const call = vi.fn();
    await expect(
      populateHostedWebSecret(config, { call, prompt: vi.fn(), report: vi.fn() }),
    ).rejects.toThrow();
    expect(call).not.toHaveBeenCalled();
  });

  it("passes values only via stdin, with no values in process arguments or child environment", () => {
    const ambient = {
      SUPABASE_SECRET_KEY: "ambient-prod-key",
      WALLIE_ENCRYPTION_KEY: "f".repeat(64),
      AWS_ENDPOINT_URL: "https://global-redirect.example",
      AWS_ENDPOINT_URL_SECRETS_MANAGER: "https://secret-redirect.example",
      AWS_CONFIG_FILE: "/tmp/attacker-config",
      AWS_SHARED_CREDENTIALS_FILE: "/tmp/attacker-credentials",
      AWS_ACCESS_KEY_ID: "ambient-credential",
      HTTPS_PROXY: "https://proxy-redirect.example",
    };
    for (const [name, value] of Object.entries(ambient)) vi.stubEnv(name, value);
    const input = "synthetic-secret-value";
    const args = ["secretsmanager", "put-secret-value", "--secret-string", "file:///dev/stdin"];
    type Spawn = (
      name: string,
      args: string[],
      options: { env: NodeJS.ProcessEnv; input: string },
    ) => { status: number; stderr: string; stdout: string };
    const spawn = vi.fn<Spawn>(() => ({
      status: 0,
      stderr: "",
      stdout: JSON.stringify({ VersionId: versionId }),
    }));
    expect(awsCommand(args, input, spawn)).toEqual({ VersionId: versionId });
    expect(spawn).toHaveBeenCalledOnce();
    const [name, childArgs, options] = spawn.mock.calls[0];
    expect(name).toBe("aws");
    expect(childArgs).toEqual(args);
    expect(options.input).toBe(input);
    expect(options.env.AWS_PROFILE).toBe("wallie-staging");
    expect(options.env.AWS_IGNORE_CONFIGURED_ENDPOINT_URLS).toBe("true");
    for (const key of Object.keys(ambient)) expect(options.env[key]).toBeUndefined();

    const failed = () => awsCommand([], input, () => ({ status: 1, stderr: input, stdout: "" }));
    expect(failed).toThrow("reviewed contract");
    expect(failed).not.toThrow(input);
  });

  it("rejects piped input and secret-bearing flags without echoing their text", () => {
    const result = spawnSync(process.execPath, [script, "--secret-string", "must-not-print-me"], {
      input: "must-not-print-me",
      encoding: "utf8",
      timeout: 5_000,
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("Stopped");
    expect(result.stderr).not.toContain("must-not-print-me");
  });
});
