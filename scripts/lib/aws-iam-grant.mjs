import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

/**
 * Parse options that must each appear once, without surrounding spaces.
 * `requiredFor` narrows the accepted names once the values are known.
 */
export function parseExactOptions(names, requiredFor = () => names) {
  const { values, positionals, tokens } = parseArgs({
    allowPositionals: true,
    tokens: true,
    options: Object.fromEntries(names.map((name) => [name, { type: "string" }])),
  });
  const required = requiredFor(values);
  if (
    positionals.length !== 0 ||
    tokens.filter((token) => token.kind === "option").length !== required.length ||
    Object.keys(values).length !== required.length ||
    required.some(
      (name) => typeof values[name] !== "string" || values[name] !== values[name].trim(),
    )
  ) {
    throw new Error(
      `Provide each option exactly once: ${required.map((name) => `--${name}`).join(" ")}`,
    );
  }
  return values;
}

/** A grant lasts long enough to use and never longer than a day. */
export function requireGrantExpiry(expiresAt) {
  if (typeof expiresAt !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(expiresAt))
    throw new Error("Invalid UTC --expires-at");
  const expiration = Date.parse(expiresAt);
  const remaining = expiration - Date.now();
  if (
    !Number.isFinite(expiration) ||
    new Date(expiration).toISOString() !== expiresAt.replace(/Z$/, ".000Z") ||
    remaining < 2 * 60 * 60 * 1000 ||
    remaining > 24 * 60 * 60 * 1000
  ) {
    throw new Error("--expires-at must be a real UTC time 2 to 24 hours from now");
  }
}

/** Print an `infra/aws` policy template in which every statement stops at `expiresAt`. */
export function printTimedPolicy(templateName, replacements, expiresAt) {
  const template = readFileSync(
    new URL(`../../infra/aws/${templateName}`, import.meta.url),
    "utf8",
  );
  const rendered = template.replace(/<([A-Z_]+)>/g, (_, key) => {
    if (!Object.hasOwn(replacements, key)) throw new Error(`Unknown policy placeholder: ${key}`);
    return replacements[key];
  });
  const policy = JSON.parse(rendered);
  for (const statement of policy.Statement) {
    statement.Condition.DateLessThan = { "aws:CurrentTime": expiresAt };
  }
  if (JSON.stringify(policy).length > 6_144)
    throw new Error("Rendered policy exceeds IAM's 6,144-character managed-policy limit");
  console.log(JSON.stringify(policy, null, 2));
}
