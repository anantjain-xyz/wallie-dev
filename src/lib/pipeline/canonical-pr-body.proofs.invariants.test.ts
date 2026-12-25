import fc from "fast-check";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { describe, expect, it } from "vitest";

import { renderCanonicalPrBody, type CanonicalPrBodyInput } from "./canonical-pr-body";

const ORIGIN = "https://wallie.dev";
const markdown = unified().use(remarkParse).use(remarkGfm);

type Node = { type: string; url?: string; children?: Node[] };
const nodesOf = (node: Node): Node[] => [node, ...(node.children ?? []).flatMap(nodesOf)];

// Labels come from agents, so some look like Markdown images of a repository file.
const label = fc.oneof(
  fc.stringMatching(/^[A-Za-z][A-Za-z0-9 ,-]{0,30}[a-z]$/),
  fc.constantFrom("![shot](docs/shot.png)", "[link](docs/shot.png)", "Desktop [ready]"),
);

describe("proofs in the pull request description", () => {
  // Fix: 0ccfbb82 (#197)
  it("are each one link into Wallie, and never an embedded image or a link to a raw GitHub file", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(
          fc.record({
            id: fc.uuid(),
            label,
            evidenceKey: fc.stringMatching(/^[a-z][a-z0-9-]{0,20}$/),
            widthPx: fc.integer({ min: 1, max: 4_000 }),
            heightPx: fc.integer({ min: 1, max: 4_000 }),
            sha256: fc.stringMatching(/^[a-f0-9]{64}$/),
          }),
          { minLength: 1, maxLength: 5, selector: (proof) => proof.id },
        ),
        fc.uniqueArray(
          fc.record({
            id: fc.uuid(),
            kind: fc.constantFrom("screenshot" as const, "video" as const),
            label,
          }),
          { maxLength: 3, selector: (proof) => proof.id },
        ),
        (visualProofs, browserProofs) => {
          const input: CanonicalPrBodyInput = {
            appOrigin: ORIGIN,
            workspaceSlug: "acme",
            sessionNumber: 12,
            sessionTitle: "Show the page",
            artifactId: "11111111-1111-4111-8111-111111111111",
            stageSlug: "build",
            stageName: "Build",
            runId: "55555555-5555-4555-8555-555555555555",
            commitSha: "a".repeat(40),
            validation: [],
            visualProofs,
            browserProofs,
          };
          const nodes = nodesOf(markdown.parse(renderCanonicalPrBody(input)));
          expect(nodes.filter((node) => node.type === "image" || node.type === "html")).toEqual([
            expect.objectContaining({ value: expect.stringContaining("checkpoint-summary:start") }),
            expect.objectContaining({ value: expect.stringContaining("checkpoint-summary:end") }),
          ]);
          const links = nodes.filter((node) => node.type === "link").map((node) => node.url ?? "");
          expect(links.filter((url) => new URL(url).origin !== ORIGIN)).toEqual([]);
          for (const { id } of [...visualProofs, ...browserProofs]) {
            expect(links.filter((url) => new URL(url).hash.includes(id))).toHaveLength(1);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
