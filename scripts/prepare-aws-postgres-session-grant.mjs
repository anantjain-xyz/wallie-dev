import { parseExactOptions, printTimedPolicy, requireGrantExpiry } from "./lib/aws-iam-grant.mjs";

const commonOptions = ["policy", "account-id", "region", "expires-at"];
const networkOptions = ["vpc-id", "database-security-group-id", "logs-endpoint-id"];
const templates = {
  network: "postgres-session-network-grant-policy.template.json",
  host: "postgres-session-host-grant-policy.template.json",
};

try {
  const values = parseExactOptions([...commonOptions, ...networkOptions], ({ policy }) => {
    if (!Object.hasOwn(templates, policy)) throw new Error("Use --policy network or host");
    return policy === "network" ? [...commonOptions, ...networkOptions] : commonOptions;
  });
  const policyName = values.policy;
  const account = values["account-id"];
  const region = values.region;
  const expiresAt = values["expires-at"];
  if (!/^[0-9]{12}$/.test(account)) throw new Error("Invalid --account-id");
  if (!/^(?!cn-|us-gov-|us-iso-)[a-z]{2}-[a-z]+-[0-9]+$/.test(region))
    throw new Error("Invalid commercial --region");
  if (policyName === "network") {
    for (const [name, prefix] of [
      ["vpc-id", "vpc"],
      ["database-security-group-id", "sg"],
      ["logs-endpoint-id", "vpce"],
    ]) {
      if (!new RegExp(`^${prefix}-[a-f0-9]{17}$`).test(values[name]))
        throw new Error(`Invalid --${name}`);
    }
  }
  requireGrantExpiry(expiresAt);

  const replacements = Object.fromEntries(
    Object.keys(values)
      .filter((name) => name !== "policy" && name !== "expires-at")
      .map((name) => [name.replaceAll("-", "_").toUpperCase(), values[name]]),
  );
  printTimedPolicy(templates[policyName], replacements, expiresAt);
} catch (error) {
  console.error(`[aws-postgres-session-grant] ${error.message}`);
  process.exitCode = 1;
}
