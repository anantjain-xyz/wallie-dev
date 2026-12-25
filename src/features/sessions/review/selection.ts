import { createArtifactSourceAnchor, type ArtifactSourceAnchor } from "./source-anchor";

const isAnnotated = (text: Node) => Boolean(text.parentElement?.closest("[data-ts]"));

/** The first or last annotated text in `range`, unless the way to it passes over words. */
function nearestText(root: HTMLElement, range: Range, from: "start" | "end") {
  const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, (text) =>
    range.intersectsNode(text) && isAnnotated(text)
      ? NodeFilter.FILTER_ACCEPT
      : NodeFilter.FILTER_SKIP,
  );
  const text = from === "start" ? texts.firstChild() : texts.lastChild();
  if (!text) return null;
  const passedOver = range.cloneRange();
  if (from === "start") passedOver.setEndBefore(text);
  else passedOver.setStartAfter(text);
  if (passedOver.toString().trim()) return null;
  return { node: text, offset: from === "start" ? 0 : text.textContent!.length };
}

/**
 * The annotated text a selection boundary stands for. Triple-click, select-all and keyboard
 * selection can end on a checkbox, a rule or a line break: those are passed over towards the
 * selected text. Text without source coordinates is not, so no selected words are dropped. A
 * triple-click on a paragraph that ends with such text ends at the start of the next block,
 * so there the text just outside the selection keeps every selected word.
 */
function textBoundary(root: HTMLElement, selected: Range, edge: "start" | "end") {
  const node = edge === "start" ? selected.startContainer : selected.endContainer;
  const offset = edge === "start" ? selected.startOffset : selected.endOffset;
  if (!root.contains(node)) return null;
  const isText = node.nodeType === Node.TEXT_NODE;
  if (isText && isAnnotated(node)) return { node, offset };
  const inside = nearestText(root, selected, edge);
  if (inside || isText || !selected.toString().trim()) return inside;
  if (offset !== (edge === "start" ? node.childNodes.length : 0)) return null;
  const outside = document.createRange();
  outside.selectNodeContents(root);
  if (edge === "start") outside.setEnd(node, offset);
  else outside.setStart(node, offset);
  return nearestText(root, outside, edge === "start" ? "end" : "start");
}

/** Map a DOM boundary to a server-annotated exact source text node. */
function sourcePoint(root: HTMLElement, selected: Range, edge: "start" | "end"): number | null {
  const boundary = textBoundary(root, selected, edge);
  if (!boundary) return null;
  const { node, offset } = boundary;
  const span = node.parentElement?.closest<HTMLElement>("[data-ts]");
  if (!span || !root.contains(span)) return null;
  const start = Number(span.dataset.ts);
  const end = Number(span.dataset.te);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return null;
  const range = document.createRange();
  range.selectNodeContents(span);
  range.setEnd(node, offset);
  const prefix = range.toString();
  const lastUnit = prefix.charCodeAt(prefix.length - 1);
  // A UTF-16 DOM offset may split an astral character. Never round it silently.
  if (lastUnit >= 0xd800 && lastUnit <= 0xdbff) return null;
  const position = start + Array.from(prefix).length;
  return position <= end ? position : null;
}

export function selectedArtifactSourceAnchor(
  root: HTMLElement,
  source: string,
  selection: Selection | null = window.getSelection(),
): ArtifactSourceAnchor | null {
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
  const range = selection.getRangeAt(0);
  const start = sourcePoint(root, range, "start");
  const end = sourcePoint(root, range, "end");
  if (start === null || end === null) return null;
  try {
    return createArtifactSourceAnchor(source, start, end);
  } catch {
    return null;
  }
}
