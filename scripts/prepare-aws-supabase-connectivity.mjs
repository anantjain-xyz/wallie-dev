import { parseArgs } from "node:util";

import { printTimedPolicy, requireGrantExpiry } from "./lib/aws-iam-grant.mjs";

try {
  const { values, positionals, tokens } = parseArgs({
    allowPositionals: true,
    tokens: true,
    options: {
      "account-id": { type: "string" },
      region: { type: "string" },
      "vpc-id": { type: "string" },
      "expires-at": { type: "string" },
    },
  });
  if (
    positionals.length !== 0 ||
    tokens.filter((token) => token.kind === "option").length !== 4 ||
    Object.keys(values).length !== 4
  ) {
    throw new Error("Use --account-id, --region, --vpc-id, and --expires-at exactly once");
  }
  const { "account-id": account, region, "vpc-id": vpc, "expires-at": expiresAt } = values;
  if (typeof account !== "string" || !/^[0-9]{12}$/.test(account))
    throw new Error("Invalid --account-id");
  if (typeof region !== "string" || !/^(?!cn-|us-gov-|us-iso-)[a-z]{2}-[a-z]+-[0-9]+$/.test(region))
    throw new Error("Invalid commercial --region");
  if (typeof vpc !== "string" || !/^vpc-[a-f0-9]{17}$/.test(vpc))
    throw new Error("Invalid --vpc-id");
  requireGrantExpiry(expiresAt);

  const replacements = { ACCOUNT_ID: account, REGION: region, VPC_ID: vpc };
  printTimedPolicy("supabase-connectivity-policy.template.json", replacements, expiresAt);
} catch (error) {
  console.error(`[aws-supabase-connectivity] ${error.message}`);
  process.exitCode = 1;
}
