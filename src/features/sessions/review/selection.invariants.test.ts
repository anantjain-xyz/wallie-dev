// @vitest-environment jsdom

import fc from "fast-check";
import { afterEach, expect, it } from "vitest";

import { renderMarkdownToHtml } from "@/components/shared/markdown-content.server";

import { selectedArtifactSourceAnchor } from "./selection";

afterEach(() => {
  window.getSelection()?.removeAllRanges();
  document.body.replaceChildren();
});

const word = fc.constantFrom("retry", "café", "🚀 launch", "é", "two words");
const inline = fc.tuple(
  word,
  fc.constantFrom(
    (text: string) => text,
    (text: string) => `**${text}**`,
    (text: string) => `*${text}*`,
    (text: string) => `\`${text}\``,
    (text: string) => `[**${text}**](https://example.com)`,
  ),
);
const line = fc
  .array(inline, { minLength: 1, maxLength: 3 })
  .map((parts) => parts.map(([text, format]) => format(text)).join(" then "));
const artifact = fc
  .array(
    fc.tuple(
      line,
      fc.constantFrom(
        (text: string) => text,
        (text: string) => `## ${text}`,
        (text: string) => `- ${text}`,
        (text: string) => `- [ ] ${text}`,
        (text: string) => `| ${text} | b |\n|---|---|\n| c | d |`,
        (text: string) => `${text}\n\n---`,
        (text: string) => `> ${text}`,
        (text: string) => `\`\`\`\n${text}\n\`\`\``,
      ),
    ),
    { minLength: 1, maxLength: 4 },
  )
  .map((blocks) => blocks.map(([text, format]) => format(text)).join("\n\n"));

/** Every element boundary at the same place as the start or the end of `text`, innermost first. */
function elementBoundaries(root: Element, text: Node, edge: "start" | "end") {
  const boundaries: { node: Node; offset: number }[] = [];
  for (let node = text; node !== root && node.parentNode; node = node.parentNode) {
    const index = [...node.parentNode.childNodes].indexOf(node as ChildNode);
    boundaries.push({ node: node.parentNode, offset: edge === "start" ? index : index + 1 });
    if (edge === "start" ? node.previousSibling : node.nextSibling) break;
  }
  return boundaries;
}

// Fix: fa5d7b06 (#625)
it("anchors a selection of whole text runs to the same source whether its ends are text positions or any element boundary at the same place", () => {
  fc.assert(
    fc.property(
      artifact,
      fc.nat(),
      fc.nat(),
      fc.nat(6),
      fc.nat(6),
      (source, one, two, startLevel, endLevel) => {
        document.body.innerHTML = renderMarkdownToHtml(source, true);
        const root = document.body;
        const runs = [...root.querySelectorAll<HTMLElement>("[data-ts]")];
        fc.pre(runs.length > 0);
        const [first, last] = [one % runs.length, two % runs.length].sort((a, b) => a - b);
        const [from, to] = [runs[first!]!, runs[last!]!];
        const startText = from.firstChild!;
        const endText = to.lastChild!;
        const starts = [
          { node: startText, offset: 0 },
          ...elementBoundaries(root, startText, "start"),
        ];
        const ends = [
          { node: endText, offset: endText.textContent!.length },
          ...elementBoundaries(root, endText, "end"),
        ];
        const start = starts[startLevel % starts.length]!;
        const end = ends[endLevel % ends.length]!;

        const selection = window.getSelection()!;
        selection.removeAllRanges();
        const range = document.createRange();
        range.setStart(start.node, start.offset);
        range.setEnd(end.node, end.offset);
        selection.addRange(range);

        const anchor = selectedArtifactSourceAnchor(root, source);
        const points = [...source];
        const [ts, te] = [Number(from.dataset.ts), Number(to.dataset.te)];
        expect(anchor).toMatchObject({ start: ts, end: te, quote: points.slice(ts, te).join("") });
        expect(anchor!.quote.startsWith(from.textContent!)).toBe(true);
        expect(anchor!.quote.endsWith(to.textContent!)).toBe(true);
      },
    ),
    { numRuns: 200 },
  );
});

/** Every boundary in `root` that is not on annotated text, in document order. */
function bareBoundaries(root: Element) {
  const boundaries: { node: Node; offset: number }[] = [];
  const visit = (node: Node) => {
    if (node.parentElement?.closest("[data-ts]")) return;
    const children = [...node.childNodes];
    const length = node.nodeType === Node.TEXT_NODE ? node.textContent!.length : children.length;
    for (let offset = 0; offset <= length; offset += 1) {
      boundaries.push({ node, offset });
      if (children[offset]) visit(children[offset]!);
    }
  };
  visit(root);
  return boundaries;
}

it("anchors the annotated text inside a selection whose ends are on a checkbox, a rule, a line break or any other place without it, and never loses selected words or adds others", () => {
  fc.assert(
    fc.property(artifact, fc.nat(), fc.nat(), fc.nat(), fc.nat(), (source, one, two, from, to) => {
      document.body.innerHTML = renderMarkdownToHtml(source, true);
      const root = document.body;
      const runs = [...root.querySelectorAll<HTMLElement>("[data-ts]")];
      fc.pre(runs.length > 0);
      const [first, last] = [one % runs.length, two % runs.length].sort((a, b) => a - b);
      /** Where a boundary is from a run's text: -1 before, 0 on, 1 after. */
      const side = (run: HTMLElement, { node, offset }: { node: Node; offset: number }) => {
        const text = document.createRange();
        text.selectNodeContents(run.firstChild!);
        return text.comparePoint(node, offset);
      };
      const bare = bareBoundaries(root);
      const starts = bare.filter(
        (at) => side(runs[first!]!, at) < 0 && (first === 0 || side(runs[first! - 1]!, at) > 0),
      );
      const ends = bare.filter(
        (at) =>
          side(runs[last!]!, at) > 0 &&
          (last === runs.length - 1 || side(runs[last! + 1]!, at) < 0),
      );
      const start = starts[from % starts.length]!;
      const end = ends[to % ends.length]!;
      window.getSelection()!.setBaseAndExtent(start.node, start.offset, end.node, end.offset);

      const [before, after] = [document.createRange(), document.createRange()];
      before.setStart(start.node, start.offset);
      before.setEndBefore(runs[first!]!);
      after.setStartAfter(runs[last!]!);
      after.setEnd(end.node, end.offset);
      const [lostBefore, lostAfter] = [before, after].map((passed) => `${passed}`.trim());
      const [ts, te] = [Number(runs[first!]!.dataset.ts), Number(runs[last!]!.dataset.te)];
      const anchor = selectedArtifactSourceAnchor(root, source);
      if (!lostBefore && !lostAfter) {
        expect(anchor).toMatchObject({
          end: te,
          quote: [...source].slice(ts, te).join(""),
          start: ts,
        });
        return;
      }
      if (!anchor) return;
      // Words without coordinates at an end are kept by reaching the next text outside, and only
      // when no unselected words lie before it.
      const [previous, next] = [runs[first! - 1], runs[last! + 1]];
      const [outsideBefore, outsideAfter] = [document.createRange(), document.createRange()];
      if (previous) outsideBefore.setStartAfter(previous);
      outsideBefore.setEnd(start.node, start.offset);
      outsideAfter.setStart(end.node, end.offset);
      if (next) outsideAfter.setEndBefore(next);
      if (lostBefore) expect(`${outsideBefore}`.trim(), "adds words before").toBe("");
      if (lostAfter) expect(`${outsideAfter}`.trim(), "adds words after").toBe("");
      expect(anchor).toMatchObject({
        end: lostAfter ? Number(next?.dataset.ts) : te,
        start: lostBefore ? Number(previous?.dataset.te) : ts,
      });
    }),
    { numRuns: 200 },
  );
});
