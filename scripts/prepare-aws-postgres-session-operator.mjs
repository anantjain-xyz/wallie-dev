import { parseExactOptions, printTimedPolicy, requireGrantExpiry } from "./lib/aws-iam-grant.mjs";

const required = ["account-id", "region", "instance-id", "expires-at"];

try {
  const values = parseExactOptions(required);

  const account = values["account-id"];
  const region = values.region;
  const instance = values["instance-id"];
  const expiresAt = values["expires-at"];
  if (!/^[0-9]{12}$/.test(account)) throw new Error("Invalid --account-id");
  if (!/^(?!cn-|us-gov-|us-iso-)[a-z]{2}-[a-z]+-[0-9]+$/.test(region))
    throw new Error("Invalid commercial --region");
  if (!/^i-[a-f0-9]{17}$/.test(instance)) throw new Error("Invalid --instance-id");
  requireGrantExpiry(expiresAt);

  const replacements = { ACCOUNT_ID: account, REGION: region, INSTANCE_ID: instance };
  printTimedPolicy("postgres-session-operator-policy.template.json", replacements, expiresAt);
} catch (error) {
  console.error(`[aws-postgres-session-operator] ${error.message}`);
  process.exitCode = 1;
}
