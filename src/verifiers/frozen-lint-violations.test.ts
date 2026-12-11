import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";
import nextTs from "eslint-config-next/typescript";
import { describe, expect, it } from "vitest";

import { frozenLintViolations } from "../../eslint-rules/frozen-violations.mjs";
import wallieDisciplinePlugin from "../../eslint-rules/wallie-discipline.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const frozen = Object.entries(frozenLintViolations);

describe("frozen lint violations", () => {
  it.each(frozen)("lists only existing files for %s", (_rule, files) => {
    expect(files.filter((file) => !existsSync(`${root}${file}`))).toEqual([]);
    expect([...files].sort()).toEqual(files);
  });

  it("drops a file from the list once it no longer violates its rule", async () => {
    const eslint = new ESLint({
      cwd: root,
      overrideConfigFile: true,
      overrideConfig: [
        ...nextTs,
        {
          files: ["**/*.{ts,tsx}"],
          linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: "off" },
          plugins: { "wallie-discipline": wallieDisciplinePlugin },
          rules: Object.fromEntries(frozen.map(([rule]) => [rule, "error"])),
        },
      ],
    });
    const stale: string[] = [];
    for (const [rule, files] of frozen) {
      if (files.length === 0) continue;
      const results = await eslint.lintFiles([...files]);
      for (const result of results) {
        if (!result.messages.some((message) => message.ruleId === rule)) {
          stale.push(`${rule}: ${result.filePath.slice(root.length)}`);
        }
      }
    }
    expect(stale, "Remove these entries from eslint-rules/frozen-violations.mjs").toEqual([]);
  }, 60_000);
});
