import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { verificationEventPayloadSchemas } from "./webhook-payloads";

const read = (file: string) => readFileSync(path.join(process.cwd(), file), "utf8");

/** GitHub's App settings show `pull_request_review` as "Pull request review". */
const label = (name: string) => {
  const words = name.replaceAll("_", " ");
  return words[0].toUpperCase() + words.slice(1);
};

const events = [
  ...Object.keys(verificationEventPayloadSchemas),
  "issues",
  "issue_comment",
  "deployment_status",
].map(label);

describe.each([
  ["README.md", "### 5. Create a GitHub App"],
  ["docs/deployment/self-hosting.md", "## 5. Create the production GitHub App"],
])("GitHub App setup steps in %s", (file, heading) => {
  const [, afterHeading] = read(file).split(`${heading}\n`);
  const section = afterHeading.split(/^#{2,3} /m)[0];

  it("subscribes to every event the webhook route handles", () => {
    const line = section.split("\n").find((text) => text.includes("Subscribe to events"))!;
    const listed = [...line.matchAll(/`([A-Z][^`]*)`/g)].map(([, name]) => name);
    expect(listed.sort()).toEqual([...events].sort());
  });

  it.each([
    "Contents",
    "Pull requests",
    "Issues",
    "Checks",
    "Commit statuses",
    "Actions",
    "Deployments",
    "Metadata",
  ])("requests the %s permission", (permission) => {
    expect(section).toMatch(
      new RegExp(`^  - (?:\\*\\*)?${permission}(?:\\*\\*)?(?::| →) \\*\\*Read`, "m"),
    );
  });
});
