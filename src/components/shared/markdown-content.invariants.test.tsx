// @vitest-environment jsdom

import fc from "fast-check";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { loadStylesheet, type Stylesheet } from "@/app/stylesheet.fixtures";
import {
  renderConversationMarkdown,
  renderMarkdownToHtml,
} from "@/components/shared/markdown-content.server";

let styles: Stylesheet;
beforeAll(async () => {
  styles = await loadStylesheet();
}, 60_000);

afterEach(() => document.body.replaceChildren());

function show(html: string) {
  document.body.innerHTML = html;
  return document.body;
}

const word = fc.stringMatching(/^[a-z]{1,9}$/);
const line = fc.array(word, { maxLength: 6, minLength: 1 }).map((words) => words.join(" "));

const fence = fc
  .tuple(fc.constantFrom("", "ts", "diff", "bash"), fc.array(line, { maxLength: 4 }))
  .map(([language, lines]) => ["```" + language, ...lines, "```"].join("\n"));
const indentedCode = line.map((text) => `    ${text}`);
const table = fc
  .integer({ max: 5, min: 1 })
  .chain((columns) =>
    fc.array(fc.array(word, { maxLength: columns, minLength: columns }), {
      maxLength: 4,
      minLength: 1,
    }),
  )
  .map(([head, ...rows]) =>
    [head!, head!.map(() => "---"), ...rows].map((cells) => `| ${cells.join(" | ")} |`).join("\n"),
  );
const nested = (block: fc.Arbitrary<string>) =>
  fc.tuple(block, fc.constantFrom("", "> ", "> > ", "- ")).map(([text, prefix]) =>
    text
      .split("\n")
      .map((row, index) => (prefix === "- " && index > 0 ? `  ${row}` : prefix + row))
      .join("\n"),
  );
const other = fc.oneof(
  line,
  line.map((text) => `## ${text}`),
  line.map((text) => `- [ ] ${text}`),
  line.map((text) => `Run \`${text}\` first.`),
);

const SEPARATE_ROOTS = ["home", "Users", "root", "tmp", "private/tmp", "private/var", "var"].concat(
  ["workspace", "workspaces", "mnt/data"],
);
const segment = fc.oneof(fc.stringMatching(/^[A-Za-z0-9_-]{1,8}$/), fc.constantFrom("a b", "é"));
/** Every way the scanner has to see through: hosts, slashes, dot segments and letter case. */
const sandboxPath = fc
  .record({
    detour: fc.constantFrom("", "docs/../", "./", "a/b/../../"),
    root: fc.constantFrom("vercel/sandbox", ...SEPARATE_ROOTS),
    segments: fc.array(segment, { maxLength: 3 }),
    slash: fc.constantFrom("/", "//", "\\"),
    origin: fc.constantFrom(
      "",
      "",
      "https://wallie.dev",
      "HTTP://www.Wallie.dev",
      "//wallie.dev",
      "https://wallie.dev.",
    ),
    upper: fc.boolean(),
  })
  .map(({ detour, origin, root, segments, slash, upper }) => {
    const path = `/${detour}${[root, ...segments].join("/")}`;
    const spelled = `/${path.slice(1).replaceAll("/", origin ? "/" : slash)}`;
    return origin + (upper ? spelled.toUpperCase() : spelled);
  });
const fileUrl = fc
  .tuple(
    fc.constantFrom("file:", "FILE:", "sandbox:", "Sandbox:"),
    fc.constantFrom("/", "///", ""),
    fc.array(segment, { maxLength: 4, minLength: 1 }),
  )
  .map(([scheme, slashes, segments]) => scheme + slashes + segments.join("/"));
const drivePath = fc
  .tuple(fc.constantFrom("C", "d"), fc.constantFrom("/", "\\"), fc.array(segment, { minLength: 1 }))
  .map(([drive, slash, segments]) => `${drive}:${slash}${segments.join(slash)}`);

/** Percent-encodes the characters `mask` picks, `layers` times over. */
const encoded = (destination: fc.Arbitrary<string>) =>
  fc
    .record({
      destination,
      layers: fc.integer({ max: 3, min: 0 }),
      mask: fc.array(fc.boolean(), { maxLength: 12, minLength: 1 }),
    })
    .map(({ destination: text, layers, mask }) => {
      if (layers === 0) return text;
      let result = [...text]
        .map((character, index) =>
          mask[index % mask.length]
            ? [...new TextEncoder().encode(character)]
                .map((byte) => `%${byte.toString(16).padStart(2, "0")}`)
                .join("")
            : character,
        )
        .join("");
      for (let layer = 1; layer < layers; layer += 1) result = result.replaceAll("%", "%25");
      return result;
    });
/** A byte sequence that is not UTF-8, or no escape at all, must not hide the rest of the path. */
const malformedEscape = fc.constantFrom("", "", "/%FF.png", "/%zz", "/%", "/%E2%28");
/** Backslashes are escaped, so that Markdown keeps them in the destination. */
const markup = fc
  .constantFrom(
    (destination: string) => `See [the file](<${destination}>).`,
    (destination: string) => `See ![the file](<${destination}>).`,
    (destination: string) => `See [the file][ref].\n\n[ref]: <${destination}>`,
  )
  .map((write) => (destination: string) => write(destination.replaceAll("\\", "\\\\")));

describe("renderMarkdown", () => {
  // Fix: 23ac211f (#285)
  it("lets a keyboard reach every scrolling part of an artifact or conversation, and names it", () => {
    fc.assert(
      fc.property(
        nested(fc.oneof(fence, indentedCode)),
        nested(table),
        fc.array(fc.oneof(other, nested(fence), nested(table)), { maxLength: 4 }),
        fc.boolean(),
        fc.integer({ max: 1600, min: 280 }),
        (code, cells, rest, conversation, width) => {
          const markdown = [code, cells, ...rest].join("\n\n");
          const page = show(
            conversation
              ? `<div class="artifact-content">${renderConversationMarkdown(markdown)}</div>`
              : renderMarkdownToHtml(markdown),
          );
          const scrolling = [...page.querySelectorAll("*")].filter((element) =>
            /auto|scroll/.test(
              styles.value(element, ["overflow", "overflow-x", "overflow-y"], { width }) ?? "",
            ),
          );
          expect(scrolling.length).toBeGreaterThanOrEqual(2);
          for (const element of scrolling) {
            const label = element.outerHTML.slice(0, 80);
            expect((element as HTMLElement).tabIndex, label).toBe(0);
            expect(element.getAttribute("aria-label")?.trim(), label).toBeTruthy();
            // A label is only exposed on an element that has a role.
            expect(element.getAttribute("role"), label).toBeTruthy();
          }
        },
      ),
      { numRuns: 40 },
    );
  });

  // Fix: a340c739 (#611)
  it("renders no link to a sandbox file, however its path, host or percent-encoding is spelled, and keeps ordinary links", () => {
    const ordinary = fc
      .tuple(
        fc.constantFrom(
          "https://example.com/tmp/",
          "https://github.com/home/",
          "docs/",
          "/w/acme/",
        ),
        fc.stringMatching(/^[a-z]{1,8}$/),
      )
      .map((parts) => parts.join(""));
    fc.assert(
      fc.property(
        encoded(
          fc.oneof({ arbitrary: sandboxPath, weight: 4 }, fileUrl, {
            arbitrary: drivePath,
            weight: 1,
          }),
        ),
        malformedEscape,
        ordinary,
        markup,
        (path, malformed, visible, write) => {
          const hidden = path + malformed;
          const page = show(renderMarkdownToHtml(write(hidden)));
          expect(page.querySelector("a, img")?.outerHTML, hidden).toBeUndefined();
          // A title alone reaches neither keyboard, touch nor most screen reader users.
          expect(page.textContent, hidden).toContain(
            "the file (Evidence unavailable: not retained after the run)",
          );
          const kept = visible + malformed;
          const link = show(renderMarkdownToHtml(write(kept))).querySelector("a");
          expect(link?.getAttribute("href"), kept).toContain(visible);
        },
      ),
      {
        examples: [
          ["/%76ercel/sandbox", "/%FF.png", "docs/a", (url) => `[the file](<${url}>)`],
          ["/%74mp", "/%zz", "docs/a", (url) => `[the file](<${url}>)`],
        ],
        numRuns: 300,
      },
    );
  });
});
