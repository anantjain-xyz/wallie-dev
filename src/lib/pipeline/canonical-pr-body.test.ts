import { expect, it } from "vitest";

import {
  MAX_CANONICAL_PR_BODY_LENGTH,
  buildCanonicalPullRequestBody,
  neutralizeEvidenceLinks,
} from "./canonical-pr-body";

const sessionId = "22222222-2222-4222-8222-222222222222";
const checkpointRunId = "55555555-5555-4555-8555-555555555555";
const footer = `Wallie session ${sessionId}\n\nAccepted checkpoint: ${checkpointRunId}`;
const truncationNotice = "[Output truncated to fit GitHub's pull request description limit.]";

function bodyFor(artifactJson: unknown): string {
  return buildCanonicalPullRequestBody({
    sessionId,
    checkpointRunId,
    artifactJson: artifactJson as Parameters<
      typeof buildCanonicalPullRequestBody
    >[0]["artifactJson"],
  });
}

function hasLoneSurrogate(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      index++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

it("places the stage output before a separator and the session/checkpoint footer", () => {
  expect(bodyFor("# Build summary\n\nShipped the change.")).toBe(
    `# Build summary\n\nShipped the change.\n\n---\n\n${footer}`,
  );
});

it.each([
  ["null", null],
  ["undefined", undefined],
  ["empty string", ""],
  ["blank string", "   \n\t "],
  ["object", { summary: "not markdown" }],
  ["number", 42],
])("falls back to the metadata-only body for a %s artifact", (_label, artifactJson) => {
  expect(bodyFor(artifactJson)).toBe(footer);
});

it("rewrites Wallie-internal evidence links and images outside code", () => {
  const markdown = [
    "See [Review evidence](wallie-evidence:review/report) and ![Shot](wallie-evidence:checks/shot).",
    "Also [Case](WALLIE-EVIDENCE:checks/report) and [Encoded](wallie-evidence:review%2Freport).",
    'A [titled](<wallie-evidence:checks/report> "report") image ![Alt](wallie-evidence:x "y").',
    "Keep [Docs](https://example.com/docs) and [Local](./README.md) and ![Https](https://x/y.png).",
    "Inline `[Code](wallie-evidence:review/report)` stays.",
    "",
    "```md",
    "[Fenced](wallie-evidence:review/report)",
    "![Fenced](wallie-evidence:checks/shot)",
    "```",
  ].join("\n");

  const output = neutralizeEvidenceLinks(markdown);

  expect(output).toContain("See Review evidence (view in Wallie) and Shot (view in Wallie).");
  expect(output).toContain("Also Case (view in Wallie) and Encoded (view in Wallie).");
  expect(output).toContain("A titled (view in Wallie) image Alt (view in Wallie).");
  expect(output).toContain("Keep [Docs](https://example.com/docs) and [Local](./README.md)");
  expect(output).toContain("![Https](https://x/y.png)");
  expect(output).toContain("Inline `[Code](wallie-evidence:review/report)` stays.");
  expect(output).toContain("[Fenced](wallie-evidence:review/report)");
  expect(output).toContain("![Fenced](wallie-evidence:checks/shot)");
});

it.each([65_535, 65_536, 65_537, 100_000])(
  "keeps a %i-character artifact within GitHub's body limit and preserves the footer",
  (size) => {
    const body = bodyFor("a".repeat(size));
    expect(body.length).toBeLessThanOrEqual(MAX_CANONICAL_PR_BODY_LENGTH);
    expect(body.endsWith(footer)).toBe(true);
    expect(body).toContain(truncationNotice);
    expect(body.indexOf(truncationNotice)).toBeLessThan(body.lastIndexOf("\n\n---\n\n"));
  },
);

it("never splits a UTF-16 surrogate pair when truncating", () => {
  const body = bodyFor("😀".repeat(60_000));
  expect(body.length).toBeLessThanOrEqual(MAX_CANONICAL_PR_BODY_LENGTH);
  expect(body.endsWith(footer)).toBe(true);
  expect(hasLoneSurrogate(body)).toBe(false);
});
