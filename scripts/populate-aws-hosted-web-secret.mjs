import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";

const account = "111614490109";
const region = "us-west-2";
const arn =
  "arn:aws:secretsmanager:us-west-2:111614490109:secret:/wallie/staging/web/runtime-vDeDr4";
const secretName = "/wallie/staging/web/runtime";
const expectedTags = {
  Project: "Wallie",
  Environment: "staging",
  ManagedBy: "Terraform",
  WallieStack: "wallie-staging-application",
  Component: "runtime-secrets",
  Name: secretName,
};
const versionPattern = /^[A-Za-z0-9_-]{32,64}$/;
// The same rule as isEncryptionKey in src/env/encryption-key.ts: a shorter
// all-hex value is a hex key that was cut short, not base64.
const hexKey = /^[0-9a-fA-F]+$/;
const base64Key = /^[A-Za-z0-9+/_-]{43,}={0,2}$/;

function isEncryptionKey(value) {
  return hexKey.test(value) ? value.length >= 64 : base64Key.test(value);
}

function check(condition) {
  if (!condition)
    throw new Error("Hosted web secret input or AWS metadata differs from the reviewed contract");
}

export function hostedConfig(versionId, hostedOrigin, existingOrigin) {
  check(versionPattern.test(versionId ?? ""));
  let origin, existing;
  try {
    origin = new URL(hostedOrigin);
    existing = new URL(existingOrigin);
  } catch {
    throw new Error("Invalid hosted Supabase origin");
  }
  check(
    origin.protocol === "https:" &&
      origin.origin === hostedOrigin &&
      /^[a-z0-9-]+\.supabase\.co$/.test(origin.hostname) &&
      existing.protocol === "https:" &&
      existing.origin === existingOrigin &&
      /^[a-z0-9-]+\.supabase\.co$/.test(existing.hostname) &&
      origin.origin === existing.origin,
  );
  return { account, region, hostedOrigin, existingOrigin, secrets: { web: { arn, versionId } } };
}

export function hostedPutRequest(config, values) {
  check(config.account === account && config.region === region && config.secrets?.web?.arn === arn);
  check(versionPattern.test(config.secrets.web.versionId));
  check(
    typeof values.supabaseSecretKey === "string" &&
      values.supabaseSecretKey.startsWith("sb_secret_") &&
      values.supabaseSecretKey.length > "sb_secret_".length &&
      values.supabaseSecretKey.length <= 4096 &&
      !/\s/.test(values.supabaseSecretKey),
  );
  check(
    typeof values.wallieEncryptionKey === "string" && isEncryptionKey(values.wallieEncryptionKey),
  );
  return {
    SecretId: arn,
    ClientRequestToken: config.secrets.web.versionId,
    SecretString: JSON.stringify({
      SUPABASE_SECRET_KEY: values.supabaseSecretKey,
      WALLIE_ENCRYPTION_KEY: values.wallieEncryptionKey,
    }),
    VersionStages: ["AWSCURRENT"],
  };
}

function verifySecretDescription(response) {
  check(response?.ARN === arn);
  check(response.Name === secretName);
  check(
    response.Description ===
      "Wallie staging web runtime secret configuration; values managed outside Terraform.",
  );
  check(Array.isArray(response.Tags) && response.Tags.length === 6);
  const tags = Object.fromEntries(response.Tags.map(({ Key, Value }) => [Key, Value]));
  check(Object.keys(tags).length === 6);
  check(Object.entries(expectedTags).every(([key, value]) => tags[key] === value));
  for (const field of [
    "DeletedDate",
    "KmsKeyId",
    "RotationLambdaARN",
    "OwningService",
    "PrimaryRegion",
  ])
    check(response[field] === undefined);
  check(response.RotationEnabled === undefined || response.RotationEnabled === false);
  check(response.RotationRules === undefined || Object.keys(response.RotationRules).length === 0);
  check(response.ReplicationStatus === undefined || response.ReplicationStatus.length === 0);
  check(response.SecretString === undefined && response.SecretBinary === undefined);
}

function verifyMetadata(config, description, policy, versions, state) {
  verifySecretDescription(description);
  const { versionId: id } = config.secrets.web;
  for (const response of [policy, versions]) {
    check(response?.ARN === arn);
    check(response.Name === secretName);
    check(response.SecretString === undefined && response.SecretBinary === undefined);
  }
  check(policy.ResourcePolicy === undefined);
  check(Array.isArray(versions.Versions) && versions.NextToken === undefined);
  if (state === "empty") {
    check(versions.Versions.length === 0);
    check(Object.keys(description.VersionIdsToStages ?? {}).length === 0);
  } else {
    check(versions.Versions.length === 1);
    check(versions.Versions[0].VersionId === id);
    check(JSON.stringify(versions.Versions[0].VersionStages) === '["AWSCURRENT"]');
    check(
      JSON.stringify(description.VersionIdsToStages) === JSON.stringify({ [id]: ["AWSCURRENT"] }),
    );
  }
}

function cliEnv() {
  // Keep only the local CLI login context. In particular, ambient endpoint and
  // proxy overrides must never redirect a request that carries SecretString.
  return {
    HOME: process.env.HOME,
    PATH: process.env.PATH,
    AWS_PROFILE: "wallie-staging",
    AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: "true",
    AWS_EC2_METADATA_DISABLED: "true",
    AWS_PAGER: "",
    AWS_CLI_AUTO_PROMPT: "off",
  };
}

export function awsCommand(args, input, spawn = spawnSync) {
  const result = spawn("aws", args, {
    encoding: "utf8",
    input,
    env: cliEnv(),
    maxBuffer: 1024 * 1024,
    timeout: 30_000,
  });
  // Do not emit AWS CLI stderr: a CLI error might include request parameters.
  check(!result.error && result.status === 0 && !result.stderr);
  return JSON.parse(result.stdout);
}

function aws(config, service, action, args = [], input) {
  return awsCommand(
    ["--region", config.region, "--no-cli-pager", "--output", "json", service, action, ...args],
    input,
  );
}

function metadata(config, call) {
  const args = ["--secret-id", arn];
  return {
    description: call(config, "secretsmanager", "describe-secret", args),
    policy: call(config, "secretsmanager", "get-resource-policy", args),
    versions: call(config, "secretsmanager", "list-secret-version-ids", [
      ...args,
      "--include-deprecated",
      "--no-paginate",
    ]),
  };
}

export async function populateHostedWebSecret(config, { call = aws, prompt, report }) {
  check(config.account === account && config.region === region && config.secrets?.web?.arn === arn);
  check(
    Object.keys(config.secrets).length === 1 && versionPattern.test(config.secrets.web.versionId),
  );
  check(
    hostedConfig(config.secrets.web.versionId, config.hostedOrigin, config.existingOrigin)
      .hostedOrigin === config.hostedOrigin,
  );
  const identity = call(config, "sts", "get-caller-identity");
  check(
    identity.Account === account && identity.Arn === `arn:aws:iam::${account}:user/wallie-local`,
  );
  const before = metadata(config, call);
  verifyMetadata(config, before.description, before.policy, before.versions, "empty");
  const values = await prompt(config.hostedOrigin);
  const request = hostedPutRequest(config, values);
  const fresh = metadata(config, call);
  verifyMetadata(config, fresh.description, fresh.policy, fresh.versions, "empty");
  const response = call(
    config,
    "secretsmanager",
    "put-secret-value",
    [
      "--secret-id",
      request.SecretId,
      "--client-request-token",
      request.ClientRequestToken,
      "--version-stages",
      "AWSCURRENT",
      "--secret-string",
      "file:///dev/stdin",
    ],
    request.SecretString,
  );
  check(response.ARN === arn && response.Name === secretName);
  check(response.VersionId === request.ClientRequestToken);
  check(JSON.stringify(response.VersionStages) === '["AWSCURRENT"]');
  check(response.SecretString === undefined && response.SecretBinary === undefined);
  const after = metadata(config, call);
  verifyMetadata(config, after.description, after.policy, after.versions, "populated");
  report({
    secretArn: arn,
    versionId: request.ClientRequestToken,
    status: "version-metadata-matched",
  });
}

async function hiddenPrompt(label) {
  check(process.stdin.isTTY && process.stdout.isTTY && process.stdin.setRawMode);
  return new Promise((resolve, reject) => {
    let value = "";
    const wasRaw = process.stdin.isRaw ?? false;
    function finish(error) {
      process.stdin.off("data", onData);
      process.stdin.setRawMode(wasRaw);
      process.stdin.pause();
      process.stdout.write("\n");
      if (error) reject(error);
      else resolve(value);
    }
    function onData(data) {
      for (const byte of data) {
        if (byte === 3) return finish(new Error("Interrupted"));
        if (byte === 10 || byte === 13) return finish();
        if (byte === 8 || byte === 127) value = value.slice(0, -1);
        else if (byte >= 33 && byte <= 126 && value.length < 4096)
          value += String.fromCharCode(byte);
        else return finish(new Error("Invalid secret input"));
      }
    }
    process.stdin.setRawMode(true);
    process.stdin.on("data", onData);
    process.stdout.write(`${label}: `);
    process.stdin.resume();
  });
}

async function promptValues(origin) {
  const supabaseSecretKey = await hiddenPrompt(`${origin} active sb_secret key (hidden)`);
  const wallieEncryptionKey = await hiddenPrompt(
    "EXISTING production WALLIE_ENCRYPTION_KEY (hidden)",
  );
  const confirmation = await hiddenPrompt(
    "Repeat EXISTING production WALLIE_ENCRYPTION_KEY (hidden)",
  );
  check(wallieEncryptionKey === confirmation);
  return { supabaseSecretKey, wallieEncryptionKey };
}

function parseConfig(argv) {
  const { values, positionals, tokens } = parseArgs({
    args: argv,
    allowPositionals: true,
    tokens: true,
    options: {
      "version-id": { type: "string" },
      "hosted-origin": { type: "string" },
      "existing-origin": { type: "string" },
    },
  });
  check(positionals.length === 0 && tokens.length === 3 && Object.keys(values).length === 3);
  return hostedConfig(values["version-id"], values["hosted-origin"], values["existing-origin"]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const config = parseConfig(process.argv.slice(2));
    check(process.stdin.isTTY && process.stdout.isTTY);
    const history = spawnSync("aws", ["configure", "get", "cli_history"], {
      encoding: "utf8",
      env: cliEnv(),
      timeout: 10_000,
    });
    check(!history.error && !history.stderr && [0, 1].includes(history.status));
    check(history.stdout.trim() === "" || history.stdout.trim() === "disabled");
    await populateHostedWebSecret(config, {
      prompt: promptValues,
      report: (record) => console.log(JSON.stringify(record)),
    });
  } catch {
    console.error(
      "[aws-hosted-web-secret] Stopped. No values were printed. Inspect version metadata before any retry; a write may have succeeded.",
    );
    process.exitCode = 1;
  }
}
