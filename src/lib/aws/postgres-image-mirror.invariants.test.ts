import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

type RunOptions = { env?: NodeJS.ProcessEnv; timeout?: number };
type Runner = (command: string, args: string[], options?: RunOptions) => Promise<string | Buffer>;
type Mirror = (
  options: Record<string, string>,
  dependencies: {
    archiveSource: (input: { source: string }) => Promise<{ root: string }>;
    cwd: string;
    env: NodeJS.ProcessEnv;
    now: () => number;
    run: Runner;
    tempRoot: string;
    wait: (ms: number) => Promise<void>;
  },
) => Promise<{ receipt: { digest: string | null; uploadStatus: string } }>;

let mirrorPostgresImage: Mirror;
let directory: string;
beforeAll(async () => {
  ({ mirrorPostgresImage } = await import(
    new URL("../../../scripts/mirror-aws-postgres-image.mjs", import.meta.url).href
  ));
  directory = mkdtempSync(join(tmpdir(), "wallie-mirror-invariants-"));
});
afterAll(() => rmSync(directory, { force: true, recursive: true }));

const account = "123456789012";
const region = "us-west-2";
const repositoryName = "wallie-staging/supabase-postgres";
const repositoryUri = `${account}.dkr.ecr.${region}.amazonaws.com/${repositoryName}`;
const repositoryArn = `arn:aws:ecr:${region}:${account}:repository/${repositoryName}`;
const sha = (bytes: Buffer) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
const manifestType = "application/vnd.oci.image.manifest.v1+json";
const child = Buffer.from(
  JSON.stringify({
    config: { digest: `sha256:${"b".repeat(64)}` },
    layers: [{ digest: `sha256:${"c".repeat(64)}` }],
    mediaType: manifestType,
    schemaVersion: 2,
  }),
);
const index = Buffer.from(
  JSON.stringify({
    manifests: [
      {
        digest: sha(child),
        mediaType: manifestType,
        platform: { architecture: "amd64", os: "linux" },
        size: child.length,
      },
    ],
    mediaType: "application/vnd.oci.image.index.v1+json",
    schemaVersion: 2,
  }),
);
const tag = `upstream-sha256-${sha(index).slice(7)}`;
const second = 1000;
const minute = 60 * second;

type Durations = { call: number; copy: number; identity: number };

/** AWS and the registry on a virtual clock: every login lasts `lifetimes[n]` from when it is read. */
function simulate(lifetimes: number[], durations: Durations) {
  let time = Date.parse("2026-09-25T00:00:00Z");
  let logins = 0;
  let copiedAt = 0;
  const expiries = new Map<string | undefined, number>();
  const aws = (operation: string, args: string[]): unknown => {
    switch (operation) {
      case "export-credentials": {
        const key = `synthetic-key-${logins}`;
        const expiry = time + lifetimes[logins++ % lifetimes.length];
        expiries.set(key, expiry);
        return {
          AccessKeyId: key,
          Expiration: new Date(expiry).toISOString(),
          SecretAccessKey: "synthetic-secret",
          SessionToken: "synthetic-token",
          Version: 1,
        };
      }
      case "get-caller-identity":
        return {
          Account: account,
          Arn: `arn:aws:iam::${account}:user/wallie-local`,
          UserId: "AIDAABCDEFGHIJKLMNOPQ",
        };
      case "describe-repositories":
        return {
          repositories: [
            {
              encryptionConfiguration: { encryptionType: "AES256" },
              imageScanningConfiguration: { scanOnPush: true },
              imageTagMutability: "IMMUTABLE",
              registryId: account,
              repositoryArn,
              repositoryName,
              repositoryUri,
            },
          ],
        };
      case "list-tags-for-resource":
        return { tags: [{ Key: "WallieStack", Value: "wallie-staging-registry" }] };
      case "get-registry-scanning-configuration":
        return { registryId: account, scanningConfiguration: { scanType: "BASIC" } };
      case "batch-get-repository-scanning-configuration":
        return {
          failures: [],
          scanningConfigurations: [
            { repositoryArn, repositoryName, scanFrequency: "SCAN_ON_PUSH", scanOnPush: true },
          ],
        };
      case "describe-images":
        if (!args.includes("--image-ids")) return { imageDetails: [] };
        if (!copiedAt)
          throw Object.assign(new Error("absent"), { awsCode: "ImageNotFoundException" });
        return {
          imageDetails: [
            {
              imageDigest: sha(index),
              imageTags: [tag],
              registryId: account,
              repositoryName,
            },
          ],
        };
      case "get-login-password":
        return "synthetic-ecr-token";
      case "describe-image-scan-findings":
        return {
          imageId: { imageDigest: sha(child) },
          imageScanFindings: {
            findingSeverityCounts: {},
            imageScanCompletedAt: new Date(copiedAt).toISOString(),
          },
          imageScanStatus: { status: "COMPLETE" },
          registryId: account,
          repositoryName,
        };
      default:
        throw new Error(`Unexpected AWS operation ${operation}`);
    }
  };
  const run: Runner = async (command, args, options = {}) => {
    if (command === "aws") {
      if (args[1] !== "export-credentials") {
        const expiry = expiries.get(options.env?.AWS_ACCESS_KEY_ID) ?? 0;
        if (expiry <= time)
          throw Object.assign(new Error("expired"), { awsCode: "ExpiredTokenException" });
        time += args[1] === "get-caller-identity" ? durations.identity : durations.call;
      }
      const result = aws(args[1], args);
      return typeof result === "string" ? result : JSON.stringify(result);
    }
    if (args[0] === "inspect") return args.at(-1)?.includes(sha(child)) ? child : index;
    if (args[0] === "login") {
      writeFileSync(args[args.indexOf("--authfile") + 1], "synthetic", { mode: 0o600 });
    }
    if (args[0] === "copy") {
      time += durations.copy;
      copiedAt = time;
    }
    return "ok";
  };
  return mirrorPostgresImage(
    { "account-id": account, profile: "wallie-staging", region, revision: "a".repeat(40) },
    {
      archiveSource: async ({ source }) => {
        mkdirSync(join(source, "infra/supabase"), { recursive: true });
        writeFileSync(
          join(source, "infra/supabase/upstream.lock.json"),
          JSON.stringify({
            digests: { db: sha(index) },
            images: { db: "supabase/postgres:17.6.1.136" },
          }),
        );
        return { root: directory };
      },
      cwd: directory,
      env: { NODE_ENV: "test" },
      now: () => time,
      run,
      tempRoot: directory,
      wait: async (ms) => {
        time += ms;
      },
    },
  );
}

describe("PostgreSQL ECR image mirror credentials", () => {
  // Fix: 79166541 (#531)
  it("completes with every login that outlives its identity check and one AWS call, however long the registry copy takes", async () => {
    // One call needs 150 s: its 120 s timeout and a 30 s margin.
    const spare = fc.oneof(
      { arbitrary: fc.integer({ max: 12 * minute, min: 1 }), weight: 3 },
      { arbitrary: fc.integer({ max: 12 * 60 * minute, min: 12 * minute }), weight: 1 },
    );
    await fc.assert(
      fc.asyncProperty(
        fc.array(spare, { maxLength: 4, minLength: 1 }),
        fc.record({
          call: fc.integer({ max: 119 * second, min: 0 }),
          copy: fc.integer({ max: 30 * minute, min: second }),
          identity: fc.integer({ max: 119 * second, min: 0 }),
        }),
        async (spares, durations) => {
          const lifetimes = spares.map((time) => 150 * second + durations.identity + time);
          const { receipt } = await simulate(lifetimes, durations);
          expect(receipt).toMatchObject({ digest: sha(index), uploadStatus: "confirmed" });
        },
      ),
      { numRuns: 60 },
    );
  });
});
