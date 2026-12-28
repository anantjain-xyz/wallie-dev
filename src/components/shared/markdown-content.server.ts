import "server-only";

import { createHash } from "node:crypto";

import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import rehypeStringify from "rehype-stringify";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";

import type { SanitizedMarkdownHtml } from "@/components/shared/markdown-content";

type HtmlNode = {
  children?: HtmlNode[];
  properties?: Record<string, unknown>;
  position?: { start: { offset?: number }; end: { offset?: number } };
  tagName?: string;
  type: string;
  value?: string;
};

// Only classes that other code or CSS selects by name. Every other element is
// styled from `.artifact-content` in globals.css, because a long artifact repeats
// each tag thousands of times in both the HTML document and the RSC payload.
const classesByTag: Record<string, string> = {
  h1: "artifact-heading-1",
  h2: "artifact-heading-2",
  h3: "artifact-heading-3",
  h4: "artifact-heading-4",
  pre: "artifact-pre",
};

function textContent(node: HtmlNode): string {
  if (node.type === "text") return node.value ?? "";
  return (node.children ?? []).map(textContent).join("");
}

const UNAVAILABLE_EVIDENCE =
  "This evidence was not retained with this artifact. Temporary sandbox files cannot be opened after the run.";
// The title above reaches only a mouse, so the text itself gives the short reason.
const UNAVAILABLE_LABEL = " (Evidence unavailable: not retained after the run)";

/** A conservative prefilter; Markdown can percent- or entity-encode the scheme. */
export function mayContainEvidenceLinks(markdown: string): boolean {
  return /wallie-evidence:|%|&/i.test(markdown);
}

function decodeUrl(value: string): string {
  // Nested escaping must not turn a filesystem destination into a website link.
  for (;;) {
    try {
      const decoded = decodeURIComponent(value);
      if (decoded === value) return value;
      value = decoded;
    } catch {
      return value;
    }
  }
}

// The escapes of one UTF-8 character.
const ENCODED_CHARACTER =
  /%[0-7][\da-f]|%[cd][\da-f]%[89ab][\da-f]|%e[\da-f](?:%[89ab][\da-f]){2}|%f[0-7](?:%[89ab][\da-f]){3}/gi;

/** Like decodeUrl, but a malformed escape stays as written and the others are still decoded. */
function decodeValidEscapes(value: string): string {
  for (;;) {
    const decoded = value.replace(ENCODED_CHARACTER, decodeUrl);
    if (decoded === value) return value;
    value = decoded;
  }
}

function isSandboxPath(href: string): boolean {
  // Check both readings: decoding more may reveal a sandbox root, but it must
  // never turn a path that decodeUrl already recognizes back into a link.
  return [decodeUrl(href), decodeValidEscapes(href)].some(isDecodedSandboxPath);
}

function isDecodedSandboxPath(decoded: string): boolean {
  let value = decoded.trim().replaceAll("\\", "/");
  if (/^(?:file|sandbox):/i.test(value) || /^[a-z]:\//i.test(value)) return true;

  let absolutePath = value.startsWith("/");
  if (/^(?:https?:)?\/\//i.test(value)) {
    try {
      const url = new URL(value, "https://wallie.dev");
      if (!["wallie.dev", "www.wallie.dev"].includes(url.hostname.replace(/\.$/, ""))) return false;
      value = decodeUrl(url.pathname);
      absolutePath = true;
    } catch {
      return false;
    }
  }

  // Resolve dot segments before checking known sandbox roots. Relative repository
  // paths (including home/... and ../docs/...) remain ordinary document links.
  let path: string;
  try {
    // A same-host pathname beginning with // is still a path, never a new host.
    path = new URL(value.replace(/\/+/g, "/"), "https://wallie.dev/").pathname;
  } catch {
    return false;
  }
  if (/^\/vercel\/sandbox(?:\/|$)/i.test(path)) return true;
  return (
    absolutePath &&
    /^\/(?:home|Users|root|tmp|private\/(?:tmp|var)|var|workspace|workspaces|mnt\/data)(?:\/|$)/i.test(
      path,
    )
  );
}

/** Rewrite only server-resolved evidence identities, then sanitize the resulting URLs. */
function resolveEvidenceLinks(links: ReadonlyMap<string, string>) {
  function visit(node: HtmlNode) {
    for (const child of node.children ?? []) visit(child);
    if (node.type !== "element" || !["a", "img"].includes(node.tagName ?? "")) return;
    const property = node.tagName === "img" ? "src" : "href";
    const href = node.properties?.[property];
    if (typeof href !== "string") return;
    const decodedHref = decodeValidEscapes(href).trim();
    const evidence = /^wallie-evidence:/i.test(decodedHref);
    const key = evidence ? `wallie-evidence:${decodedHref.slice("wallie-evidence:".length)}` : null;
    if (key && links.has(key)) {
      node.properties![property] = links.get(key);
      return;
    }
    if (!evidence && !isSandboxPath(href)) return;
    if (node.tagName === "img") {
      const alt = node.properties?.alt;
      node.children = [
        { type: "text", value: `🖼 ${typeof alt === "string" && alt ? alt : "image"}` },
      ];
    }
    node.tagName = "span";
    node.properties = { title: UNAVAILABLE_EVIDENCE };
    node.children = [...(node.children ?? []), { type: "text", value: UNAVAILABLE_LABEL }];
  }
  return (tree: unknown) => visit(tree as HtmlNode);
}

function styleNode(
  node: HtmlNode,
  images: "link" | "text",
  parent?: HtmlNode,
  index = -1,
  inLink = false,
) {
  for (const [childIndex, child] of (node.children ?? []).entries()) {
    styleNode(child, images, node, childIndex, inLink || node.tagName === "a");
  }

  if (node.type !== "element" || !node.tagName) return;
  node.properties ??= {};
  const tagClass = classesByTag[node.tagName];
  if (tagClass) node.properties.className = [tagClass];

  if (node.tagName === "a") {
    const { href } = node.properties;
    const footnote =
      node.properties.dataFootnoteRef !== undefined ||
      node.properties.dataFootnoteBackref !== undefined;
    if (footnote && typeof href === "string" && href.startsWith("#")) {
      // Sanitizing prefixes every id but no href, so follow the id it wrote.
      node.properties.href = `#${defaultSchema.clobberPrefix}${href.slice(1)}`;
    } else {
      node.properties.target = "_blank";
      node.properties.rel = ["noopener", "noreferrer", "nofollow"];
    }
  }

  if (node.tagName === "span" && node.properties.title === UNAVAILABLE_EVIDENCE) {
    node.properties.className = ["text-muted", "break-words"];
    node.properties.ariaDisabled = "true";
  }

  if (node.tagName === "code") {
    const inherited = Array.isArray(node.properties.className)
      ? node.properties.className.filter((value): value is string => typeof value === "string")
      : [];
    node.properties.className =
      parent?.tagName === "pre" ? ["artifact-code-block", ...inherited] : ["artifact-inline-code"];
  }

  if (node.tagName === "pre") {
    node.properties.ariaLabel = "Code block";
    node.properties.role = "group";
    node.properties.tabIndex = 0;
  }

  // Never auto-load agent-controlled image URLs. Images become explicit links
  // that a reviewer can choose to open. Inside a link they become its text,
  // because a nested link would end the outer one.
  if (node.tagName === "img" && parent?.children && index >= 0) {
    const href = typeof node.properties.src === "string" ? node.properties.src : undefined;
    const alt = typeof node.properties.alt === "string" ? node.properties.alt.trim() : "";
    if (images === "text") {
      parent.children[index] = { type: "text", value: alt || "Image" };
      return;
    }
    const label = {
      type: "text",
      value: `🖼 ${alt || href || "image"}`,
      position: node.position,
    };
    if (inLink) {
      parent.children[index] = label;
      return;
    }
    parent.children[index] = {
      children: [label],
      properties: {
        href,
        rel: ["noopener", "noreferrer", "nofollow"],
        target: "_blank",
      },
      tagName: "a",
      type: "element",
    };
  }

  if (node.tagName === "table" && parent?.children && index >= 0) {
    parent.children[index] = {
      children: [node],
      properties: {
        ariaLabel: "Table",
        className: ["artifact-table-scroll"],
        role: "region",
        tabIndex: 0,
      },
      tagName: "div",
      type: "element",
    };
  }

  // Prevent an empty link label after sanitization strips a dangerous href.
  if (node.tagName === "a" && textContent(node).length === 0) {
    node.children = [{ type: "text", value: "link", position: node.position }];
  }
}

/**
 * Attach only server-derived source coordinates, after sanitization.
 *
 * Exact text spans carry `data-ts`/`data-te` (source text start/end) and
 * transformed text carries `data-rs`/`data-re` (rendered start/end), both in
 * code points. The names are short on purpose: a long artifact has one span per
 * text run, and each copy ships in the HTML document and the RSC payload.
 */
function reviewSourcePositions(source: string) {
  const offsets = new Map<number, number>();
  let utf16 = 0;
  let points = 0;
  for (const point of source) {
    offsets.set(utf16, points++);
    utf16 += point.length;
  }
  offsets.set(utf16, points);
  function visit(node: HtmlNode) {
    for (let index = 0; index < (node.children?.length ?? 0); index++) {
      const child = node.children![index]!;
      if (child.type === "text" && child.value) {
        let start = child.position?.start.offset;
        let end = child.position?.end.offset;
        // Code nodes create synthetic text children. Only a unique exact match
        // can supply offsets for selecting part of that rendered text.
        if (start === undefined && node.tagName === "code") {
          const parentStart = node.position?.start.offset;
          const parentEnd = node.position?.end.offset;
          if (parentStart !== undefined && parentEnd !== undefined) {
            const raw = source.slice(parentStart, parentEnd);
            const found = raw.indexOf(child.value);
            if (found >= 0 && raw.indexOf(child.value, found + 1) < 0) {
              start = parentStart + found;
              end = start + child.value.length;
            } else {
              start = parentStart;
              end = parentEnd;
            }
          }
        }
        if (
          start !== undefined &&
          end !== undefined &&
          start < end &&
          offsets.has(start) &&
          offsets.has(end)
        ) {
          node.children![index] = {
            type: "element",
            tagName: "span",
            properties:
              source.slice(start, end) === child.value
                ? { dataTs: offsets.get(start), dataTe: offsets.get(end) }
                : {
                    dataRs: offsets.get(start),
                    dataRe: offsets.get(end),
                  },
            children: [child],
          };
        }
      } else visit(child);
    }
  }
  return (tree: unknown) => visit(tree as HtmlNode);
}

function styleMarkdownHtml(images: "link" | "text" = "link") {
  return (tree: unknown) => styleNode(tree as HtmlNode, images);
}

type MarkdownOutputPolicy = {
  text: (value: string) => string;
  link: (href: string) => string | null;
};

const markdownTextBlocks = new Set([
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "li",
  "th",
  "td",
  "code",
]);

function restrictMarkdownOutput(policy: MarkdownOutputPolicy) {
  function visit(node: HtmlNode) {
    if (node.type === "text" && node.value) node.value = policy.text(node.value);
    if (node.type === "element") {
      // Inline formatting can split a credential assignment across text nodes.
      // If redaction changes a block, keep its safe text and discard its inline markup.
      if (node.tagName && markdownTextBlocks.has(node.tagName)) {
        const text = textContent(node);
        const redacted = policy.text(text);
        if (redacted !== text) node.children = [{ type: "text", value: redacted }];
      }
      const original = node.properties;
      node.properties = {};
      if (node.tagName === "a") {
        const href = typeof original?.href === "string" ? policy.link(original.href) : null;
        if (href) node.properties = { href, rel: ["noopener", "noreferrer", "nofollow"] };
        else node.tagName = "span";
      }
      if (node.tagName === "ol" && typeof original?.start === "number") {
        node.properties.start = original.start;
      }
      if (node.tagName === "input" && original?.type === "checkbox") {
        node.properties = { type: "checkbox", disabled: true, checked: original.checked === true };
      }
    }
    for (const child of node.children ?? []) visit(child);
  }
  return (tree: unknown) => visit(tree as HtmlNode);
}

export type RenderedMarkdown = Readonly<{
  bodyHtml: SanitizedMarkdownHtml;
  html: string;
}>;

/**
 * Several documents share one page (an artifact beside a conversation), and each
 * numbers its footnotes from 1. `documentId` also keeps apart documents with the
 * same text. Sanitization adds the anti-clobbering prefix.
 */
function footnotePrefix(markdown: string, documentId: string): string {
  return `${createHash("sha256").update(`${documentId}\n${markdown}`).digest("hex").slice(0, 8)}-`;
}

/** The only parsing, GFM, sanitization, and styling pipeline for Wallie Markdown. */
function renderMarkdownBody(
  markdown: string,
  reviewSource: boolean,
  evidenceLinks: ReadonlyMap<string, string>,
  images: "link" | "text",
  outputPolicy?: MarkdownOutputPolicy,
  documentId = "",
): SanitizedMarkdownHtml {
  const processor = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkRehype, { clobberPrefix: footnotePrefix(markdown, documentId) })
    .use(resolveEvidenceLinks, evidenceLinks)
    .use(rehypeSanitize)
    .use(styleMarkdownHtml, images);
  if (outputPolicy) processor.use(restrictMarkdownOutput, outputPolicy);
  if (reviewSource) processor.use(reviewSourcePositions, markdown);
  const rendered = processor.use(rehypeStringify).processSync(markdown);
  return String(rendered) as SanitizedMarkdownHtml;
}

export function renderMarkdown(
  markdown: string,
  reviewSource = false,
  evidenceLinks: ReadonlyMap<string, string> = new Map(),
): RenderedMarkdown {
  const bodyHtml = renderMarkdownBody(markdown, reviewSource, evidenceLinks, "link");
  return {
    bodyHtml,
    html: `<div class="artifact-content">${bodyHtml}</div>`,
  };
}

/** `messageId` keeps the footnotes of two messages with the same text apart. */
export function renderConversationMarkdown(
  markdown: string,
  { messageId, outputPolicy }: { messageId?: string; outputPolicy?: MarkdownOutputPolicy } = {},
): SanitizedMarkdownHtml {
  return renderMarkdownBody(markdown, false, new Map(), "text", outputPolicy, messageId);
}

/** Preserve the artifact API's existing full-document-fragment contract. */
export function renderMarkdownToHtml(
  markdown: string,
  reviewSource = false,
  evidenceLinks: ReadonlyMap<string, string> = new Map(),
): string {
  return renderMarkdown(markdown, reviewSource, evidenceLinks).html;
}
