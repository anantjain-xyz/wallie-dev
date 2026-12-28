import { parseExactOptions, printTimedPolicy, requireGrantExpiry } from "./lib/aws-iam-grant.mjs";

const requiredOptions = [
  "account-id",
  "region",
  "vpc-id",
  "database-security-group-id",
  "database-route-table-id",
  "ecr-api-endpoint-id",
  "ecr-dkr-endpoint-id",
  "image-layers-endpoint-id",
  "expires-at",
];

try {
  const values = parseExactOptions(requiredOptions);

  const account = values["account-id"];
  const region = values.region;
  const expiresAt = values["expires-at"];
  if (!/^[0-9]{12}$/.test(account)) throw new Error("Invalid --account-id");
  if (!/^(?!cn-|us-gov-|us-iso-)[a-z]{2}-[a-z]+-[0-9]+$/.test(region))
    throw new Error("Invalid commercial --region");

  const idTypes = {
    "vpc-id": "vpc",
    "database-security-group-id": "sg",
    "database-route-table-id": "rtb",
    "ecr-api-endpoint-id": "vpce",
    "ecr-dkr-endpoint-id": "vpce",
    "image-layers-endpoint-id": "vpce",
  };
  for (const [name, prefix] of Object.entries(idTypes)) {
    if (!new RegExp(`^${prefix}-[a-f0-9]{17}$`).test(values[name]))
      throw new Error(`Invalid --${name}`);
  }
  const endpoints = ["ecr-api-endpoint-id", "ecr-dkr-endpoint-id", "image-layers-endpoint-id"];
  if (new Set(endpoints.map((name) => values[name])).size !== endpoints.length)
    throw new Error(
      `Repeated resource ID among ${endpoints.map((name) => `--${name}`).join(", ")}`,
    );
  requireGrantExpiry(expiresAt);

  const replacements = Object.fromEntries(
    requiredOptions
      .filter((name) => name !== "expires-at")
      .map((name) => [name.replaceAll("-", "_").toUpperCase(), values[name]]),
  );
  printTimedPolicy("postgres-image-pull-grant-policy.template.json", replacements, expiresAt);
} catch (error) {
  console.error(`[aws-postgres-image-pull-grant] ${error.message}`);
  process.exitCode = 1;
}
