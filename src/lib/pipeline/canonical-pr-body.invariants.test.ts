// @vitest-environment jsdom

import fc from "fast-check";
import rehypeStringify from "rehype-stringify";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { describe, expect, it } from "vitest";

import { fitManagedPrBody, type CanonicalPrBodyInput } from "./canonical-pr-body";

const GITHUB_LIMIT = 65_536;
/** The managed block keeps at most this much stage output. */
const STAGE_OUTPUT_LIMIT = 32 * 1024;
const checkpointRunId = "55555555-5555-4555-8555-555555555555";

type HtmlNode = { type: string; value?: string; children?: HtmlNode[] };
/** Write text the way GitHub does: `>` is escaped too, so `-->` in it ends no comment. */
function escapeText(node: HtmlNode) {
  if (node.type === "text") {
    node.type = "raw";
    node.value = node.value!.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }
  node.children?.forEach(escapeText);
}
const toHtml = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkRehype, { allowDangerousHtml: true });
const renderer = toHtml().use(rehypeStringify, { allowDangerousHtml: true });
const githubRenderer = toHtml()
  .use(() => escapeText)
  .use(rehypeStringify, { allowDangerousHtml: true });

const page = document.implementation.createHTMLDocument();
/** Render as Markdown with raw HTML, then find the visible blocks no wrapper swallowed. */
function topLevelText(body: string, processor = renderer): string[] {
  page.body.innerHTML = processor.processSync(body).toString();
  return [...page.querySelectorAll("p, h2, h3")]
    .filter((element) => !element.closest("details, pre, code, script, style, textarea"))
    .map((element) => element.textContent ?? "");
}

type Structure = { open: string; close: string; content: readonly string[] };
const fenceContent = ["const a = 1;", "", "<details>", "<!-- note", "</details>", "<pre>", "~~"];
const structures: Structure[] = [
  { open: "```", close: "```", content: [...fenceContent, "~~~"] },
  { open: "  ````md", close: "  ````", content: [...fenceContent, "```", "~~~"] },
  { open: "~~~ text", close: "~~~", content: [...fenceContent, "```"] },
  { open: "<!-- note", close: "-->", content: ["words", "", "```", "<details>", "<pre>"] },
  { open: "<pre>", close: "</pre>", content: ["words", "", "```", "~~~"] },
  { open: "<?php", close: "?>", content: ["words", "", "```", "~~~"] },
  { open: "<![CDATA[", close: "]]>", content: ["words", "", "```", "~~~"] },
  { open: "<style>", close: "</style>", content: ["p {}", "", "```", "~~~"] },
  { open: "<SCRIPT>", close: "</script>", content: ["let a;", "", "```", "~~~"] },
];
const prose = fc.constantFrom(
  "Implemented the change.",
  "Inline `code`, `<details>` and ``a ` b`` in code",
  "```inline``` code",
  "## Heading",
  "<!-- closed --> text",
);
const structure = fc
  .constantFrom(...structures)
  .chain((kind) =>
    fc
      .array(fc.constantFrom(...kind.content), { maxLength: 6 })
      .map((content) => ({ kind, content })),
  );
const closed = structure.map(({ kind, content }) => [kind.open, ...content, kind.close].join("\n"));
const detailsOpener = fc.constantFrom("<details>", "<details open><summary>More</summary>");

/**
 * Agent output whose top-level blocks each follow a blank line: finished blocks, then details
 * elements and at most one more structure, all left open by the author.
 */
const openOutput = fc
  .record({
    finished: fc.array(fc.oneof(prose, closed), { maxLength: 4 }),
    details: fc.array(detailsOpener, { maxLength: 3 }),
    tail: fc.option(structure, { nil: undefined, freq: 6 }),
  })
  .map(({ finished, details, tail }) =>
    [...finished, ...details, ...(tail ? [[tail.kind.open, ...tail.content].join("\n")] : [])].join(
      "\n\n",
    ),
  );
/**
 * Agent output whose lines need the Markdown grammar to tell what is open: fences and details that
 * start, end or nest inside list items, quotes and raw HTML, with or without blank lines.
 */
const nestedOutput = fc
  .array(
    fc.tuple(
      fc.constantFrom("", "", "- ", "  ", "1. ", "> "),
      fc.constantFrom(
        "Step done.",
        "",
        "```",
        "```sh",
        "~~~",
        "<details>",
        "<details open><summary>More</summary>",
        "</details>",
        "`<details>`",
        "</pre>",
        "| `a` | <b>b</b> |",
        "<div>",
        "<!-- note",
        "<!-- note -->",
      ),
      // A progress line may end in a lone carriage return, which is a line ending too.
      fc.constantFrom("\n", "\n", "\n", "\r"),
    ),
    { minLength: 1, maxLength: 10 },
  )
  .map((lines) => lines.map(([container, line, end]) => container + line + end).join(""));

/** Closed blocks inside a details element, placed so the cut near `limit` falls among them. */
const cutOutput = (limit: number) =>
  fc
    .record({
      before: fc.integer({ min: 0, max: 700 }),
      blocks: fc.array(closed, { minLength: 12, maxLength: 24 }),
      // Lines too long to back up over make the cut land inside a line.
      padding: fc.constantFrom(0, 0, 300),
    })
    .map(({ before, blocks, padding }) => {
      const lead = `~~~\n${"x"
        .repeat(59)
        .concat("\n")
        .repeat(Math.ceil((limit - before) / 60))}~~~\n\n`;
      const inside = blocks.map((block) => block.replace("\n", `\n${"y".repeat(padding)}\n`));
      const text = `${lead}<details><summary>Log</summary>\n\n${inside.join("\n\n")}\n\n</details>`;
      return `${text}\n\n${"Trailing text.\n".repeat(150)}`;
    });

function expectVisibleSections(output: string, human: string) {
  const body = fitManagedPrBody(human, { ...input, stageOutput: output });
  expect(body).not.toBeNull();
  expect(body!.length).toBeLessThanOrEqual(GITHUB_LIMIT);
  for (const processor of [renderer, githubRenderer]) {
    const visible = topLevelText(body!, processor);
    expect(visible).toContain("Visual Proofs");
    expect(visible).toContain("Validation");
    expect(visible).toContain("No visual proofs recorded for this checkpoint.");
  }
}

const input: CanonicalPrBodyInput = {
  appOrigin: "https://wallie.dev",
  workspaceSlug: "acme",
  sessionNumber: 12,
  sessionTitle: "Fix the footer",
  artifactId: "11111111-1111-4111-8111-111111111111",
  stageSlug: "build",
  stageName: "Build",
  runId: checkpointRunId,
  commitSha: "a".repeat(40),
  validation: [{ key: "tests", status: "passed", exitCode: 0 }],
  visualProofs: [],
  browserProofs: [],
};

describe("canonical pull request body", () => {
  // Fix: 8cd66791 (#1106)
  it("keeps the managed sections visible after stage output without lists or quotes that leaves fences, comments, raw HTML blocks or details open", () => {
    fc.assert(
      fc.property(openOutput, (output) => expectVisibleSections(output, "Reviewer notes")),
      { numRuns: 100 },
    );
  });

  it("keeps the managed sections visible after fences and details left open in or next to lists, quotes and raw HTML", () => {
    fc.assert(
      fc.property(nestedOutput, (output) => expectVisibleSections(output, "Reviewer notes")),
      {
        numRuns: 400,
        examples: [
          ["- step\n\n  ```sh\n  pnpm test\nDone."],
          ["1. step\n   ```\nDone."],
          ["> ```\nDone."],
          ["<details>\n```\n<details open>"],
          ["<details>\n<!-- note"],
          ["<div>\n<pre>"],
          ["50%\r100%\n```sh\npnpm test"],
          // A `-->` in code or prose ends an open comment, so the details after it are real.
          ["1. <!-- note\n```sh\n<!-- note -->\n```\n<details>\n"],
          ["1. <!-- note\n\nRun `-->` first.\n\n<details>"],
          ["1. <!-- note\n\nThen --> next.\n\n<details>"],
          ["1. <!-- note\n```sh\n-->\n```\n<details>\n\n<!-- note -->"],
          ["1. <!-- note\n```sh\n-->\n```\n<div>\n<pre>"],
        ],
      },
    );
  });

  it("keeps the managed sections when the stage output nests too deeply to parse", () => {
    const body = fitManagedPrBody("Reviewer notes", { ...input, stageOutput: ">".repeat(32_000) });
    expect(topLevelText(body!)).toEqual(
      expect.arrayContaining(["Reviewer notes", "Visual Proofs", "Validation"]),
    );
  });

  // Fix: 8cd66791 (#1106)
  it("keeps the managed sections visible when the size limit cuts the stage output anywhere in or around any of them", () => {
    fc.assert(
      fc.property(cutOutput(STAGE_OUTPUT_LIMIT), (output) =>
        expectVisibleSections(output, "Reviewer notes"),
      ),
      { numRuns: 30 },
    );
  });
});
