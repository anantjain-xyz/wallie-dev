import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { expect, it } from "vitest";

import {
  CHECKPOINT_SUMMARY_END,
  CHECKPOINT_SUMMARY_START,
  MAX_CANONICAL_PR_BODY_LENGTH,
  closeOpenMarkdown,
  fitManagedPrBody,
  neutralizeEvidenceLinks,
  renderCanonicalPrBody,
  type CanonicalPrBodyInput,
} from "./canonical-pr-body";

const input: CanonicalPrBodyInput = {
  appOrigin: "https://wallie.dev",
  workspaceSlug: "acme",
  sessionNumber: 12,
  sessionTitle: "Implement [visual] proofs",
  artifactId: "11111111-1111-4111-8111-111111111111",
  stageSlug: "build",
  stageName: "Build",
  runId: "22222222-2222-4222-8222-222222222222",
  commitSha: "a".repeat(40),
  validation: [{ key: "tests", status: "passed", exitCode: 0 }],
  visualProofs: [
    {
      id: "33333333-3333-4333-8333-333333333333",
      label: "desktop-ready",
      evidenceKey: "e2e/desktop-ready",
      widthPx: 1280,
      heightPx: 900,
      sha256: "b".repeat(64),
    },
  ],
  browserProofs: [
    { id: "44444444-4444-4444-8444-444444444444", kind: "screenshot", label: "Browser screenshot" },
    { id: "55555555-5555-4555-8555-555555555555", kind: "video", label: "Browser recording" },
  ],
};

it("renders session, run, visual proof, browser proof, and validation links", () => {
  const body = renderCanonicalPrBody(input);
  expect(body.startsWith(CHECKPOINT_SUMMARY_START)).toBe(true);
  expect(body.endsWith(CHECKPOINT_SUMMARY_END)).toBe(true);
  expect(body).toContain(
    "https://wallie.dev/w/acme/sessions/12?artifactId=11111111-1111-4111-8111-111111111111&artifactStage=build",
  );
  expect(body).toContain("https://wallie.dev/w/acme/runs/22222222-2222-4222-8222-222222222222");
  expect(body).toContain("#visual-proof-33333333-3333-4333-8333-333333333333");
  expect(body).toContain("#browser-screenshot-44444444-4444-4444-8444-444444444444");
  expect(body).toContain("#browser-recording-55555555-5555-4555-8555-555555555555-0");
  expect(body).toContain("`1280×900`");
  expect(body).toContain("| `tests` | passed | 0 |");
  expect(body).toContain("Implement \\[visual\\] proofs");
});

it("renders an explicit empty visual proof state instead of fabricating proof", () => {
  const body = renderCanonicalPrBody({ ...input, visualProofs: [], browserProofs: [] });
  expect(body).toContain("_No visual proofs recorded for this checkpoint._");
});

it("includes stage output before the visual proofs section", () => {
  const body = renderCanonicalPrBody({ ...input, stageOutput: "# Build summary\n\nShipped." });
  expect(body).toContain("### Stage Output");
  expect(body).toContain("# Build summary\n\nShipped.");
  expect(body.indexOf("### Stage Output")).toBeLessThan(body.indexOf("### Visual Proofs"));
});

it("replaces only the managed block and preserves human description text", () => {
  const existing = `Human notes above\n\n${renderCanonicalPrBody({
    ...input,
    visualProofs: [],
  })}\n\nHuman notes below`;
  const next = fitManagedPrBody(existing, input)!;
  expect(next).toContain("Human notes above");
  expect(next).toContain("Human notes below");
  expect(next).toContain("#visual-proof-33333333-3333-4333-8333-333333333333");
  expect(next.match(/wallie:checkpoint-summary:start/g)).toHaveLength(1);
  expect(next.match(/wallie:checkpoint-summary:end/g)).toHaveLength(1);
});

it("upgrades the legacy two-line stub and appends to unrelated descriptions", () => {
  const legacy = `Wallie session 22222222-2222-4222-8222-222222222222\n\nAccepted checkpoint: 22222222-2222-4222-8222-222222222222`;
  expect(fitManagedPrBody(legacy, input)).toBe(renderCanonicalPrBody(input));
  expect(fitManagedPrBody("Hand-written PR body", input)).toBe(
    `Hand-written PR body\n\n${renderCanonicalPrBody(input)}\n`,
  );
  expect(fitManagedPrBody(null, input)).toBe(renderCanonicalPrBody(input));
});

it("pairs markers so stray or reordered human markers never duplicate or drop text", () => {
  const block = renderCanonicalPrBody(input);
  const olderInput = { ...input, visualProofs: [] };
  const older = renderCanonicalPrBody(olderInput);
  const countBlocks = (body: string) => body.match(/wallie:checkpoint-summary:start/g)?.length ?? 0;

  // An end marker before any start: append once, then keep replacing that block.
  const reordered = `Notes ${CHECKPOINT_SUMMARY_END} more ${CHECKPOINT_SUMMARY_START} tail`;
  const first = fitManagedPrBody(reordered, olderInput)!;
  expect(first.startsWith(reordered)).toBe(true);
  const second = fitManagedPrBody(first, input)!;
  expect(second).toBe(`${reordered}\n\n${block}\n`);
  expect(fitManagedPrBody(second, input)).toBe(second);

  // An orphan start before the managed block keeps the human text after it.
  const orphan = `Intro ${CHECKPOINT_SUMMARY_START} human text kept\n\n${older}\n\nOutro`;
  const merged = fitManagedPrBody(orphan, input)!;
  expect(merged).toBe(`Intro ${CHECKPOINT_SUMMARY_START} human text kept\n\n${block}\n\nOutro`);
  expect(countBlocks(merged)).toBe(2);

  // Only an end marker: append rather than discarding the description.
  expect(fitManagedPrBody(`Only ${CHECKPOINT_SUMMARY_END}`, input)).toBe(
    `Only ${CHECKPOINT_SUMMARY_END}\n\n${block}\n`,
  );
});

it("neutralizes forged markers inside agent-controlled managed content", () => {
  const forged = renderCanonicalPrBody({
    ...input,
    sessionTitle: `Title ${CHECKPOINT_SUMMARY_END}`,
    stageOutput: `Before\n${CHECKPOINT_SUMMARY_END}\nInjected\n<!-- WALLIE:checkpoint-summary:start -->`,
  });
  expect(forged.match(/wallie:checkpoint-summary:(start|end)/gi)).toEqual([
    "wallie:checkpoint-summary:start",
    "wallie:checkpoint-summary:end",
  ]);
  const existing = `Human\n\n${forged}\n\nAfter`;
  expect(fitManagedPrBody(existing, input)).toBe(
    `Human\n\n${renderCanonicalPrBody(input)}\n\nAfter`,
  );
});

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

type MdNode = { type: string; depth?: number; value?: string; url?: string; children?: MdNode[] };

function text(node: MdNode): string {
  return node.value ?? (node.children ?? []).map(text).join("");
}

/** Parse as GitHub does and require the managed sections to stay live Markdown. */
function expectManagedSectionsIntact(body: string) {
  const tree = unified().use(remarkParse).use(remarkGfm).parse(body) as MdNode;
  const top = tree.children ?? [];
  const headings = top.filter((node) => node.type === "heading").map(text);
  expect(headings).toEqual(expect.arrayContaining(["Visual Proofs", "Validation"]));
  expect(top.some((node) => node.type === "table")).toBe(true);
  expect(top.at(-1)).toMatchObject({ type: "html", value: CHECKPOINT_SUMMARY_END });
  const links: string[] = [];
  const visit = (node: MdNode) => {
    if (node.type === "link" && node.url) links.push(node.url);
    node.children?.forEach(visit);
  };
  top.forEach(visit);
  expect(
    links.some((url) => url.endsWith("#visual-proof-33333333-3333-4333-8333-333333333333")),
  ).toBe(true);
}

it.each([
  ["a cut inside a backtick fence", `Intro\n\n\`\`\`ts\n${"const value = 1;\n".repeat(4_000)}`],
  ["output that ends inside a fence", "Intro\n\n```\nnpm test"],
  ["output that ends inside a long tilde fence", "~~~~\n```\nnot a closer\n```"],
  ["a fence inside a list item", "- step\n\n  ```sh\n  pnpm test"],
  ["an unterminated HTML comment", "Done.\n\n<!-- reviewer note"],
  ["an unterminated raw pre block", "<pre>\nlog line\n\nmore log"],
  ["an unterminated CDATA block", "<![CDATA[\nraw"],
  ["an unclosed details element", "<details><summary>Logs</summary>\n\nverbose output"],
])("keeps the managed sections live after %s", (_name, stageOutput) => {
  expectManagedSectionsIntact(renderCanonicalPrBody({ ...input, stageOutput }));
});

it("closes the open structure before the truncation notice and within budget", () => {
  const body = renderCanonicalPrBody({
    ...input,
    stageOutput: `Intro\n\n\`\`\`\`ts\n${"const value = 1;\n".repeat(4_000)}`,
  });
  expect(body).toMatch(/\n````\n\n\[Stage output truncated/);
  expect(Buffer.byteLength(body)).toBeLessThanOrEqual(60 * 1024);
});

it("closes details elements and leaves balanced or code-only markup untouched", () => {
  expect(closeOpenMarkdown("<details>\n<summary>a</summary>\n\nbody")).toBe(
    "<details>\n<summary>a</summary>\n\nbody\n\n</details>",
  );
  for (const balanced of [
    "```js const inline```",
    "Use `<details>` in docs.",
    "~~~\n<details>\n~~~",
    "<!-- note -->\ntext",
    "<details>x</details>",
  ]) {
    expect(closeOpenMarkdown(balanced)).toBe(balanced);
  }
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

it("never splits a UTF-16 surrogate pair when truncating", () => {
  const body = renderCanonicalPrBody({ ...input, stageOutput: `a${"😀".repeat(60_000)}` });
  expect(body.length).toBeLessThanOrEqual(MAX_CANONICAL_PR_BODY_LENGTH);
  expect(body).toContain("[Stage output truncated");
  expect(body.endsWith(CHECKPOINT_SUMMARY_END)).toBe(true);
  expect(hasLoneSurrogate(body)).toBe(false);
});

const proofAnchor = "#visual-proof-33333333-3333-4333-8333-333333333333";
const longStage = `Intro\n\n\`\`\`ts\n${"const value = 1;\n".repeat(4_000)}`;

it("fits the managed block into the room left by preserved human text", () => {
  const human = `Reviewer notes\n${"h".repeat(50_000)}`;
  const merged = fitManagedPrBody(human, { ...input, stageOutput: longStage })!;
  expect(merged.length).toBeLessThanOrEqual(MAX_CANONICAL_PR_BODY_LENGTH);
  expect(merged.startsWith(`${human}\n\n${CHECKPOINT_SUMMARY_START}`)).toBe(true);
  expect(merged).toContain(CHECKPOINT_SUMMARY_END);
  expect(merged).toContain(proofAnchor);
  expect(merged).toContain("[Stage output truncated");
  expectManagedSectionsIntact(merged.slice(merged.indexOf(CHECKPOINT_SUMMARY_START)).trimEnd());
});

it("drops stage output before the proof links when the room is tight", () => {
  const minimal = renderCanonicalPrBody(input);
  const human = "h".repeat(MAX_CANONICAL_PR_BODY_LENGTH - minimal.length - 3);
  const merged = fitManagedPrBody(human, { ...input, stageOutput: longStage })!;
  expect(merged).toBe(`${human}\n\n${minimal}\n`);
  expect(merged.length).toBeLessThanOrEqual(MAX_CANONICAL_PR_BODY_LENGTH);
});

it("counts GitHub's UTF-16 limit and the managed byte budget separately", () => {
  const human = "\u{1F600}".repeat(28_000);
  const merged = fitManagedPrBody(human, { ...input, stageOutput: "\u{1F600}".repeat(20_000) })!;
  expect(merged.length).toBeLessThanOrEqual(MAX_CANONICAL_PR_BODY_LENGTH);
  expect(merged.startsWith(human)).toBe(true);
  expect(merged).toContain(proofAnchor);
});

it("refuses to merge when preserved text leaves no room, instead of cutting it", () => {
  const human = "h".repeat(MAX_CANONICAL_PR_BODY_LENGTH - 100);
  expect(fitManagedPrBody(human, input)).toBeNull();
  const block = renderCanonicalPrBody(input);
  const around = `${"a".repeat(40_000)}\n${block}\n${"b".repeat(25_000)}`;
  expect(fitManagedPrBody(around, input)).toBeNull();
});

it("replaces a full legacy Wallie body instead of treating it as human text", () => {
  const legacy = `# Build summary\n\n${"Shipped.\n".repeat(4_000)}\n---\n\nWallie session 22222222-2222-4222-8222-222222222222\n\nAccepted checkpoint: 55555555-5555-4555-8555-555555555555`;
  const block = renderCanonicalPrBody(input);
  expect(fitManagedPrBody(legacy, input)).toBe(block);
  expect(fitManagedPrBody(legacy.replace(/\n/g, "\r\n"), input)).toBe(block);
  const edited = `${legacy}\n\nHuman follow-up`;
  expect(fitManagedPrBody(edited, input)).toBe(`${edited}\n\n${block}\n`);
});
