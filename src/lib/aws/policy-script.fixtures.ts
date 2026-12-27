import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

/** One statement of a rendered policy; tests narrow the fields they know to be single values. */
export type Statement = {
  Sid: string;
  Effect: string;
  Action: string | string[];
  Resource: string | string[];
  Condition: Record<string, Record<string, string | string[]>>;
};

export const array = (value: string | string[]) => (Array.isArray(value) ? value : [value]);

/** Runs a policy script; rendering must work without AWS binaries, profiles, credentials or network. */
export function runOffline(
  script: string,
  args: readonly string[],
  env: Record<string, string> = {},
) {
  return spawnSync(
    process.execPath,
    [fileURLToPath(new URL(`../../../scripts/${script}`, import.meta.url)), ...args],
    { encoding: "utf8", timeout: 5_000, env: { NODE_ENV: "test", PATH: "", ...env } },
  );
}
