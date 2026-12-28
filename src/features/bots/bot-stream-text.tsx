import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * A reply as it streams, in a small Markdown subset rendered as React text
 * nodes: paragraphs, hard line breaks, headings, bold, italic, inline code,
 * fenced code blocks and simple lists. Links show their label as plain text.
 * Nothing is ever parsed as HTML, so `<script>` in the text is shown as
 * written. The stored answer, rendered by the server's sanitizing renderer,
 * replaces this when it arrives; the element classes match that renderer's
 * (`artifact-content`), so the handoff keeps the same type and spacing.
 */
export type BotStreamBlock =
  | { kind: "paragraph"; lines: string[] }
  | { kind: "heading"; level: 1 | 2 | 3 | 4; text: string }
  | { kind: "list"; ordered: boolean; start: number; items: string[] }
  | { kind: "code"; text: string };

export type BotStreamInline =
  | { kind: "text"; text: string }
  | { kind: "strong" | "em"; children: BotStreamInline[] }
  | { kind: "code"; text: string };

// A backtick fence has no other backtick on its line; ```code``` in a line is inline code.
const FENCE = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/u;
const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/u;
const BULLET = /^ {0,3}[-*+][ \t]+(.*)$/u;
const NUMBERED = /^ {0,3}(\d{1,9})[.)][ \t]+(.*)$/u;
const BLANK = /^[ \t]*$/u;

/** The text as blocks. An unclosed fence (the reply is still being written) runs to the end. */
export function botStreamBlocks(source: string): BotStreamBlock[] {
  const blocks: BotStreamBlock[] = [];
  const lines = source.replace(/\r\n?/gu, "\n").split("\n");
  let paragraph: string[] | null = null;
  let list: Extract<BotStreamBlock, { kind: "list" }> | null = null;
  const end = () => {
    paragraph = null;
    list = null;
  };
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const fence = FENCE.exec(line);
    if (fence) {
      end();
      const marker = fence[1]!;
      const body: string[] = [];
      for (index++; index < lines.length; index++) {
        const inner = lines[index]!;
        if (inner.trim().startsWith(marker) && /^[`~]+$/u.test(inner.trim())) break;
        body.push(inner);
      }
      blocks.push({ kind: "code", text: body.join("\n") });
      continue;
    }
    if (BLANK.test(line)) {
      end();
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      end();
      const level = Math.min(heading[1]!.length, 4) as 1 | 2 | 3 | 4;
      blocks.push({ kind: "heading", level, text: heading[2]! });
      continue;
    }
    const bullet = BULLET.exec(line);
    const numbered = bullet ? null : NUMBERED.exec(line);
    if (bullet || numbered) {
      const ordered = Boolean(numbered);
      const text = bullet ? bullet[1]! : numbered![2]!;
      const open = list as Extract<BotStreamBlock, { kind: "list" }> | null;
      if (open && open.ordered === ordered) {
        open.items.push(text);
      } else {
        end();
        const next: Extract<BotStreamBlock, { kind: "list" }> = {
          kind: "list",
          ordered,
          start: numbered ? Number(numbered[1]) : 1,
          items: [text],
        };
        blocks.push(next);
        list = next;
      }
      continue;
    }
    const openList = list as Extract<BotStreamBlock, { kind: "list" }> | null;
    if (openList) {
      // A lazy continuation line belongs to the item above it.
      const last = openList.items.length - 1;
      openList.items[last] = `${openList.items[last]}\n${line.trim()}`;
      continue;
    }
    const openParagraph = paragraph as string[] | null;
    if (openParagraph) {
      openParagraph.push(line);
    } else {
      const next: string[] = [line];
      blocks.push({ kind: "paragraph", lines: next });
      paragraph = next;
    }
  }
  return blocks;
}

/**
 * Inline spans: `code`, **strong** or __strong__, *em* or _em_, and
 * [label](target) as its label. A marker with no closing partner (the reply
 * is mid-sentence) stays as written.
 */
export function botStreamInline(source: string): BotStreamInline[] {
  const out: BotStreamInline[] = [];
  let text = "";
  const flush = () => {
    if (text) out.push({ kind: "text", text });
    text = "";
  };
  let index = 0;
  while (index < source.length) {
    const char = source[index]!;
    if (
      char === "\\" &&
      index + 1 < source.length &&
      /[\\`*_[\]()#+\-.!]/u.test(source[index + 1]!)
    ) {
      text += source[index + 1];
      index += 2;
      continue;
    }
    if (char === "`") {
      const run = /^`+/u.exec(source.slice(index))![0];
      const close = source.indexOf(run, index + run.length);
      if (close > index) {
        flush();
        out.push({
          kind: "code",
          text: source.slice(index + run.length, close).replace(/^ (.+) $/u, "$1"),
        });
        index = close + run.length;
        continue;
      }
      text += run;
      index += run.length;
      continue;
    }
    if (char === "*" || char === "_") {
      const double = source[index + 1] === char;
      const marker = double ? char + char : char;
      const start = index + marker.length;
      // An opener is followed by text, and `_` inside a word is a letter.
      const opens =
        start < source.length &&
        !/\s/u.test(source[start]!) &&
        !(char === "_" && /[\p{L}\p{N}]/u.test(source[index - 1] ?? ""));
      const close = opens ? findCloser(source, start, marker) : -1;
      if (close > start) {
        flush();
        out.push({
          kind: double ? "strong" : "em",
          children: botStreamInline(source.slice(start, close)),
        });
        index = close + marker.length;
        continue;
      }
      text += marker;
      index += marker.length;
      continue;
    }
    if (char === "[") {
      const link = /^\[([^\]\n]+)\]\(([^)\s]*)(?:\s+"[^"]*")?\)/u.exec(source.slice(index));
      if (link) {
        flush();
        out.push(...botStreamInline(link[1]!));
        index += link[0].length;
        continue;
      }
    }
    text += char;
    index++;
  }
  flush();
  return out;
}

function findCloser(source: string, from: number, marker: string) {
  for (let index = from; index < source.length; index++) {
    const char = source[index]!;
    if (char === "\\") {
      index++;
      continue;
    }
    if (char === "`") {
      const run = /^`+/u.exec(source.slice(index))![0];
      const close = source.indexOf(run, index + run.length);
      if (close > index) index = close + run.length - 1;
      continue;
    }
    if (!source.startsWith(marker, index) || /\s/u.test(source[index - 1] ?? "")) continue;
    // `**` must not close a single `*`, and `_` inside a word is a letter.
    if (marker.length === 1 && source[index + 1] === marker) {
      index++;
      continue;
    }
    if (marker === "_" && /[\p{L}\p{N}]/u.test(source[index + 1] ?? "")) continue;
    // Of three, the first ends a span still open inside `**`, and the last two close it.
    return source[index + 2] === marker[0] && leavesOpen(source.slice(from, index), marker)
      ? index + 1
      : index;
  }
  return -1;
}

/** Whether text inside `**` still has a single marker waiting for its partner. */
function leavesOpen(inner: string, marker: string) {
  if (marker.length !== 2) return false;
  const single = marker[0]!;
  // Joined, because an opener can be followed by a link, code or another span.
  const text = botStreamInline(inner)
    .map((node) => (node.kind === "text" ? node.text : "x"))
    .join("");
  return [...text].some((char, at, chars) => char === single && /\S/u.test(chars[at + 1] ?? ""));
}

function renderInline(nodes: readonly BotStreamInline[], keyPrefix: string): ReactNode[] {
  return nodes.map((node, index) => {
    const key = `${keyPrefix}${index}`;
    switch (node.kind) {
      case "text":
        return node.text;
      case "code":
        return (
          <code className="artifact-inline-code" key={key}>
            {node.text}
          </code>
        );
      case "strong":
        return <strong key={key}>{renderInline(node.children, `${key}.`)}</strong>;
      case "em":
        return <em key={key}>{renderInline(node.children, `${key}.`)}</em>;
    }
  });
}

/** A line ending in two spaces or a backslash breaks there; other line ends are spaces. */
function renderLines(lines: readonly string[], keyPrefix: string): ReactNode[] {
  return lines.flatMap((line, index) => {
    const last = index === lines.length - 1;
    const hard = !last && / {2,}$|\\$/u.test(line);
    const content = (hard ? line.replace(/ {2,}$|\\$/u, "") : line).trim();
    return [
      ...renderInline(botStreamInline(content), `${keyPrefix}${index}:`),
      last ? null : hard ? <br key={`${keyPrefix}${index}br`} /> : "\n",
    ];
  });
}

const HEADINGS = { 1: "h1", 2: "h2", 3: "h3", 4: "h4" } as const;

/** The blinking caret at the end of streamed text; still under reduced motion. */
function Caret() {
  return <span aria-hidden="true" className="bot-stream-caret" data-bot-stream-caret="" />;
}

export function BotStreamText({ className, text }: { className?: string; text: string }) {
  const blocks = botStreamBlocks(text);
  const caretAt = blocks.length - 1;
  return (
    <div className={cn("artifact-content", className)} data-bot-stream="">
      {blocks.map((block, index) => {
        const caret = index === caretAt ? <Caret /> : null;
        const key = `b${index}`;
        switch (block.kind) {
          case "paragraph":
            return (
              <p key={key}>
                {renderLines(block.lines, `${key}:`)}
                {caret}
              </p>
            );
          case "heading": {
            const Tag = HEADINGS[block.level];
            return (
              <Tag className={`artifact-heading-${block.level}`} key={key}>
                {renderInline(botStreamInline(block.text), `${key}:`)}
                {caret}
              </Tag>
            );
          }
          case "list": {
            const items = block.items.map((item, itemIndex) => (
              <li key={itemIndex}>
                {renderLines(item.split("\n"), `${key}:${itemIndex}:`)}
                {itemIndex === block.items.length - 1 ? caret : null}
              </li>
            ));
            return block.ordered ? (
              <ol key={key} start={block.start === 1 ? undefined : block.start}>
                {items}
              </ol>
            ) : (
              <ul key={key}>{items}</ul>
            );
          }
          case "code":
            return (
              <pre className="artifact-pre" key={key}>
                <code className="artifact-code-block">{block.text}</code>
                {caret}
              </pre>
            );
        }
      })}
      {blocks.length ? null : (
        <p>
          <Caret />
        </p>
      )}
    </div>
  );
}
