import { parseExactOptions, printTimedPolicy, requireGrantExpiry } from "./lib/aws-iam-grant.mjs";

const required = ["account-id", "region", "expires-at"];

try {
  const values = parseExactOptions(required);

  const account = values["account-id"];
  const region = values.region;
  const expiresAt = values["expires-at"];
  if (!/^[0-9]{12}$/.test(account)) throw new Error("Invalid --account-id");
  if (!/^(?!cn-|us-gov-|us-iso-)[a-z]{2}-[a-z]+-[0-9]+$/.test(region) || region === "us-east-1") {
    throw new Error("Use a commercial --region other than us-east-1");
  }
  requireGrantExpiry(expiresAt);

  const bucket = `wallie-staging-postgres-backups-${account}-${region}`;
  printTimedPolicy(
    "backup-deployment-policy.template.json",
    { ACCOUNT_ID: account, REGION: region, BUCKET_NAME: bucket },
    expiresAt,
  );
} catch (error) {
  console.error(`[aws-backup-deployment] ${error.message}`);
  process.exitCode = 1;
}
