import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

type RunOptions = { env?: NodeJS.ProcessEnv; timeout?: number };
type Runner = (command: string, args: string[], options?: RunOptions) => Promise<string>;
type Publish = (
  options: Record<string, string>,
  dependencies: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    now: () => number;
    run: Runner;
    tempRoot: string;
    wait: (ms: number) => Promise<void>;
  },
) => Promise<{ receipt: { digest: string | null; uploadStatus: string } }>;

let publishImage: Publish;
let directory: string;
beforeAll(async () => {
  ({ publishImage } = await import(
    new URL("../../../scripts/publish-aws-image.mjs", import.meta.url).href
  ));
  directory = mkdtempSync(join(tmpdir(), "wallie-publish-invariants-"));
});
afterAll(() => rmSync(directory, { force: true, recursive: true }));

const account = "123456789012";
const region = "us-west-2";
const revision = "a".repeat(40);
const imageId = `sha256:${"b".repeat(64)}`;
const repositoryName = "wallie-staging/web";
const repositoryUri = `${account}.dkr.ecr.${region}.amazonaws.com/${repositoryName}`;
const repositoryArn = `arn:aws:ecr:${region}:${account}:repository/${repositoryName}`;
const manifest = JSON.stringify({
  config: { digest: imageId },
  layers: [],
  mediaType: "application/vnd.oci.image.manifest.v1+json",
  schemaVersion: 2,
});
const digest = `sha256:${createHash("sha256").update(manifest).digest("hex")}`;
const second = 1000;
const minute = 60 * second;

type AwsCall = { operation: string; remaining: number; timeout: number };
type Plan = {
  /** Milliseconds taken by each step, by operation. */
  durations: Partial<Record<string, number>>;
  /** Operations whose first call the service refuses because it already ended the login. */
  endedEarly?: { code: string; operations: readonly string[] };
  env?: Record<string, string>;
  /** Lifetime of the nth credential snapshot, counted from when it is read. */
  lifetimes: number[];
};

/** AWS, Docker and Git on a virtual clock. */
function simulate({ durations, endedEarly, env = {}, lifetimes }: Plan) {
  let time = Date.parse("2026-09-22T01:00:00Z");
  let logins = 0;
  let pushedAt = 0;
  const expiries = new Map<string | undefined, number>();
  const awsCalls: AwsCall[] = [];
  const refusals = new Set(endedEarly?.operations);
  const dockerEnvironments: NodeJS.ProcessEnv[] = [];
  const awsResponse = (operation: string): unknown => {
    switch (operation) {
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
        throw Object.assign(new Error("absent"), { awsCode: "ImageNotFoundException" });
      case "get-login-password":
        return "synthetic-ecr-token";
      case "batch-get-image":
        return {
          failures: [],
          images: [
            {
              imageId: { imageDigest: digest },
              imageManifest: manifest,
              registryId: account,
              repositoryName,
            },
          ],
        };
      case "describe-image-scan-findings":
        return {
          imageId: { imageDigest: digest },
          imageScanFindings: {
            findingSeverityCounts: {},
            imageScanCompletedAt: new Date(pushedAt).toISOString(),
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
    if (command === "git") {
      if (args.includes("--local")) return "https://github.com/anantjain-xyz/wallie-dev.git";
      if (args.includes("--show-toplevel")) return directory;
      if (args.includes("cat-file")) return "commit";
      return args.includes("rev-parse") ? revision : "";
    }
    if (command === "aws" && args[1] === "export-credentials") {
      const key = `synthetic-key-${logins}`;
      const expiry = time + lifetimes[logins++ % lifetimes.length];
      expiries.set(key, expiry);
      return JSON.stringify({
        AccessKeyId: key,
        Expiration: new Date(expiry).toISOString(),
        SecretAccessKey: "synthetic-secret",
        SessionToken: "synthetic-token",
        Version: 1,
      });
    }
    if (command === "aws") {
      const operation = args[1];
      const key = options.env?.AWS_ACCESS_KEY_ID;
      if (refusals.delete(operation)) {
        expiries.set(key, time);
        throw Object.assign(new Error("ended early"), { awsCode: endedEarly?.code });
      }
      const remaining = (expiries.get(key) ?? 0) - time;
      awsCalls.push({ operation, remaining, timeout: options.timeout ?? Infinity });
      if (remaining <= 0)
        throw Object.assign(new Error("expired"), { awsCode: "ExpiredTokenException" });
      time += durations[operation] ?? 0;
      const response = awsResponse(operation);
      return typeof response === "string" ? response : JSON.stringify(response);
    }
    if (command !== "docker") {
      time += durations.smoke ?? 0;
      return "";
    }
    dockerEnvironments.push(options.env ?? process.env);
    const [operation] = args[0] === "--host" ? args.slice(2) : args;
    time += durations[operation] ?? 0;
    if (operation === "context") return "unix:///var/run/docker.sock";
    if (operation === "buildx")
      writeFileSync(
        args[args.indexOf("--metadata-file") + 1],
        JSON.stringify({
          "containerimage.config.digest": imageId,
          "containerimage.digest": digest,
        }),
      );
    if (operation === "image")
      return JSON.stringify([
        {
          Architecture: "amd64",
          Config: { Labels: { "org.opencontainers.image.revision": revision }, User: "node" },
          Id: imageId,
          Os: "linux",
        },
      ]);
    if (operation === "push") pushedAt = time;
    return "";
  };
  const result = publishImage(
    { "account-id": account, component: "web", profile: "wallie-staging", region, revision },
    {
      cwd: directory,
      env: { NODE_ENV: "test", ...env },
      now: () => time,
      run,
      tempRoot: directory,
      wait: async (ms) => {
        time += ms;
      },
    },
  );
  return { awsCalls, dockerEnvironments, result };
}

describe("AWS image publishing", () => {
  // Fix: d2841540 (#485)
  it("starts every AWS call with credentials that outlive its timeout, however long earlier steps take, and verifies the push", async () => {
    // One call needs 150 s: its 120 s timeout and a 30 s margin.
    const spare = fc.integer({ max: 18 * minute, min: 1 });
    const call = fc.integer({ max: 119 * second, min: 0 });
    await fc.assert(
      fc.asyncProperty(
        fc.array(spare, { maxLength: 5, minLength: 1 }),
        fc.record({
          "batch-get-image": call,
          "batch-get-repository-scanning-configuration": call,
          buildx: fc.integer({ max: 45 * minute, min: 0 }),
          "describe-image-scan-findings": call,
          "describe-images": call,
          "describe-repositories": call,
          "get-caller-identity": call,
          "get-login-password": call,
          "get-registry-scanning-configuration": call,
          "list-tags-for-resource": call,
          login: call,
          push: fc.integer({ max: 30 * minute, min: second }),
          smoke: fc.integer({ max: 10 * minute, min: 0 }),
        }),
        async (spares, durations) => {
          const needed = 150 * second + durations["get-caller-identity"];
          const lifetimes = spares.map((time) => needed + time);
          const { awsCalls, result } = simulate({ durations, lifetimes });
          await expect(result).resolves.toMatchObject({
            receipt: { digest, uploadStatus: "confirmed" },
          });
          expect(awsCalls.length).toBeGreaterThan(0);
          for (const { operation, remaining, timeout } of awsCalls) {
            expect(remaining, operation).toBeGreaterThan(timeout);
          }
        },
      ),
      { numRuns: 60 },
    );
  });

  // Fix: d2841540 (#485)
  it("verifies the push when AWS ends the login early at any registry calls, whichever expiry code it answers", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("ExpiredToken", "ExpiredTokenException"),
        fc.subarray(
          [
            "batch-get-image",
            "batch-get-repository-scanning-configuration",
            "describe-image-scan-findings",
            "describe-images",
            "describe-repositories",
            "get-login-password",
            "get-registry-scanning-configuration",
            "list-tags-for-resource",
          ],
          { minLength: 1 },
        ),
        async (code, operations) => {
          const { awsCalls, result } = simulate({
            durations: { push: second },
            endedEarly: { code, operations },
            lifetimes: [60 * minute],
          });
          await expect(result).resolves.toMatchObject({
            receipt: { digest, uploadStatus: "confirmed" },
          });
          const accepted = new Set(awsCalls.map(({ operation }) => operation));
          expect(operations.filter((operation) => !accepted.has(operation))).toEqual([]);
        },
      ),
      { numRuns: 40 },
    );
  });

  // Fix: d2841540 (#485)
  it("gives no docker subprocess a DOCKER_CONTENT_TRUST* variable, in any letter case, and keeps the others", async () => {
    const mixedCase = (name: string) =>
      fc
        .array(fc.boolean(), { maxLength: name.length, minLength: name.length })
        .map((upper) =>
          [...name].map((c, i) => (upper[i] ? c.toUpperCase() : c.toLowerCase())).join(""),
        );
    const trustName = fc
      .oneof(
        fc.constantFrom(
          "DOCKER_CONTENT_TRUST",
          "DOCKER_CONTENT_TRUST_REPOSITORY_PASSPHRASE",
          "DOCKER_CONTENT_TRUST_ROOT_PASSPHRASE",
          "DOCKER_CONTENT_TRUST_SERVER",
        ),
        fc.stringMatching(/^[A-Z_]{1,12}$/).map((suffix) => `DOCKER_CONTENT_TRUST_${suffix}`),
      )
      .chain((name) => fc.oneof(fc.constant(name), mixedCase(name)));
    const otherName = fc.constantFrom("DOCKER_CLI_HINTS", "DOCKER_CONTENT", "HTTPS_PROXY", "TRUST");
    await fc.assert(
      fc.asyncProperty(
        fc.dictionary(trustName, fc.string({ minLength: 1 }), { maxKeys: 4, minKeys: 1 }),
        fc.dictionary(otherName, fc.string({ minLength: 1 }), { maxKeys: 4 }),
        async (trust, others) => {
          const { dockerEnvironments, result } = simulate({
            durations: { push: second },
            env: { ...trust, ...others },
            lifetimes: [60 * minute],
          });
          await result;
          expect(dockerEnvironments.length).toBeGreaterThan(5);
          for (const environment of dockerEnvironments) {
            expect(
              Object.keys(environment).filter((key) => /^docker_content_trust/i.test(key)),
            ).toEqual([]);
            expect(environment).toMatchObject(others);
          }
        },
      ),
      { numRuns: 40 },
    );
  });
});
