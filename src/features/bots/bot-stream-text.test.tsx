import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { BotStreamText, botStreamBlocks, botStreamInline } from "./bot-stream-text";

const html = (text: string) => renderToStaticMarkup(<BotStreamText text={text} />);
const CARET = '<span aria-hidden="true" class="bot-stream-caret" data-bot-stream-caret=""></span>';

describe("botStreamBlocks", () => {
  it("splits paragraphs, headings, lists and fenced code", () => {
    expect(
      botStreamBlocks(
        "## Why\nIt timed out\nat 30 minutes.\n\n- one\n- two\n3. three\n```ts\nconst a = 1;\n```\nDone.",
      ),
    ).toEqual([
      { kind: "heading", level: 2, text: "Why" },
      { kind: "paragraph", lines: ["It timed out", "at 30 minutes."] },
      { kind: "list", ordered: false, start: 1, items: ["one", "two"] },
      { kind: "list", ordered: true, start: 3, items: ["three"] },
      { kind: "code", text: "const a = 1;" },
      { kind: "paragraph", lines: ["Done."] },
    ]);
  });

  it("runs a fence that is still open to the end", () => {
    expect(botStreamBlocks("Here:\n```\nline 1\nline 2")).toEqual([
      { kind: "paragraph", lines: ["Here:"] },
      { kind: "code", text: "line 1\nline 2" },
    ]);
  });

  it("does not take a line that starts with an inline code span as a fence", () => {
    const lines = ["```npm test``` runs the suite.", "Then push."];
    expect(botStreamBlocks(lines.join("\n"))).toEqual([{ kind: "paragraph", lines }]);
  });
});

describe("botStreamInline", () => {
  it("reads code, strong and emphasis, and links as their label", () => {
    expect(
      botStreamInline("**#139** cost *twice* `$0.84`, see [the run](https://x.test/r)"),
    ).toEqual([
      { kind: "strong", children: [{ kind: "text", text: "#139" }] },
      { kind: "text", text: " cost " },
      { kind: "em", children: [{ kind: "text", text: "twice" }] },
      { kind: "text", text: " " },
      { kind: "code", text: "$0.84" },
      { kind: "text", text: ", see " },
      { kind: "text", text: "the run" },
    ]);
  });

  it("closes emphasis inside strong when their markers end together", () => {
    const em = (text: string) => ({ kind: "em", children: [{ kind: "text", text }] });
    expect(botStreamInline("***Important***")).toEqual([
      { kind: "strong", children: [em("Important")] },
    ]);
    expect(botStreamInline("**a *b***")).toEqual([
      { kind: "strong", children: [{ kind: "text", text: "a " }, em("b")] },
    ]);
    expect(botStreamInline("***[Run](https://x.test/r)***")).toEqual([
      { kind: "strong", children: [em("Run")] },
    ]);
    expect(botStreamInline("***`$0.84`***")).toEqual([
      { kind: "strong", children: [{ kind: "em", children: [{ kind: "code", text: "$0.84" }] }] },
    ]);
    // With nothing open inside, the third marker starts the next span.
    expect(botStreamInline("**bold***italic*")).toEqual([
      { kind: "strong", children: [{ kind: "text", text: "bold" }] },
      em("italic"),
    ]);
  });

  it("keeps a marker with no closing partner as written, mid-sentence", () => {
    expect(botStreamInline("It cost **$0.8")).toEqual([{ kind: "text", text: "It cost **$0.8" }]);
    expect(botStreamInline("snake_case_name and 2 * 3")).toEqual([
      { kind: "text", text: "snake_case_name and 2 * 3" },
    ]);
  });
});

describe("BotStreamText", () => {
  it("renders the subset as elements with the stored answer's classes, caret last", () => {
    expect(html("It **timed** out.\n\n- one\n- `two`")).toBe(
      '<div class="artifact-content" data-bot-stream="">' +
        "<p>It <strong>timed</strong> out.</p>" +
        `<ul><li>one</li><li><code class="artifact-inline-code">two</code>${CARET}</li></ul>` +
        "</div>",
    );
  });

  it("shows HTML and script in the text as literal text", () => {
    const out = html(
      '<script>alert(1)</script> <img src=x onerror="alert(2)"> [x](javascript:alert(3))',
    );
    expect(out).not.toContain("<script");
    expect(out).not.toContain("<img");
    expect(out).not.toContain("href");
    expect(out).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(out).toContain("&lt;img src=x onerror=&quot;alert(2)&quot;&gt;");
  });

  it("breaks a line ending in two spaces, and keeps other line ends as spaces", () => {
    expect(html("one  \ntwo\nthree")).toContain("<p>one<br/>two\nthree");
  });

  it("puts the caret inside an open code block and numbers an ordered list from its start", () => {
    expect(html("```\nlet x")).toContain(
      `<pre class="artifact-pre"><code class="artifact-code-block">let x</code>${CARET}</pre>`,
    );
    expect(html("2. two\n3. three")).toContain('<ol start="2">');
  });
});
