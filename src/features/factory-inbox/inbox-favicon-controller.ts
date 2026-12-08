"use client";

import { badgedFaviconSvgDataUrl, renderBadgedFaviconDataUrl } from "./inbox-favicon";

const MANAGED_ATTRIBUTE = "data-wallie-inbox-favicon";
const BRAND = "Wallie";
const BRAND_SEPARATOR = /^\s+[—–·|-]\s+/;

type SuppressedIcon = { originalRel: string; suppressedRel: string | null };

export type InboxFaviconController = {
  show: (label: string) => Promise<void>;
  clear: () => void;
  dispose: () => void;
};

export function formatInboxDocumentTitle(baseTitle: string, label: string | null): string {
  if (!label || !baseTitle.trim()) return baseTitle;
  if (baseTitle === BRAND) return `${BRAND} (${label})`;
  if (baseTitle.startsWith(BRAND) && BRAND_SEPARATOR.test(baseTitle.slice(BRAND.length))) {
    return `${BRAND} (${label})${baseTitle.slice(BRAND.length)}`;
  }
  return `(${label}) ${baseTitle}`;
}

function isLinkElement(node: Node): node is HTMLLinkElement {
  return typeof HTMLLinkElement !== "undefined" && node instanceof HTMLLinkElement;
}

function isManaged(link: HTMLLinkElement): boolean {
  return link.hasAttribute(MANAGED_ATTRIBUTE);
}

function hasIconRel(link: HTMLLinkElement): boolean {
  const rel = link.getAttribute("rel");
  if (!rel) return false;
  return rel
    .trim()
    .split(/\s+/)
    .some((token) => token.toLowerCase() === "icon");
}

function stripIconRel(rel: string): string | null {
  const remaining = rel
    .trim()
    .split(/\s+/)
    .filter((token) => {
      const lower = token.toLowerCase();
      return lower !== "icon" && lower !== "shortcut";
    })
    .join(" ");
  return remaining || null;
}

function isStaticIconLink(node: Node, head: HTMLElement): node is HTMLLinkElement {
  return isLinkElement(node) && node.parentNode === head && !isManaged(node) && hasIconRel(node);
}

function iconLinks(head: HTMLElement): HTMLLinkElement[] {
  return [...head.children].filter((node): node is HTMLLinkElement => isStaticIconLink(node, head));
}

/**
 * Owns the dynamic browser-tab icon and unread title count. Static icon links
 * stay attached to `<head>` with their icon `rel` tokens stripped while a
 * verified badge is displayed, and both icons and title are restored when
 * cleared without clobbering a newer route's title. Detaching React-hoisted
 * `<link rel="icon">` nodes causes React 19 to throw on soft navigation when
 * unmounting `<Head>`.
 */
export function createInboxFaviconController(
  getDocument: () => Document | null = () => (typeof document === "undefined" ? null : document),
): InboxFaviconController {
  let managed: HTMLLinkElement | null = null;
  let managedHref: string | null = null;
  const suppressed = new Map<HTMLLinkElement, SuppressedIcon>();
  let observer: MutationObserver | null = null;
  let titleLabel: string | null = null;
  let baseTitle: string | null = null;
  let appliedTitle: string | null = null;
  let active = false;
  let generation = 0;

  function syncTitle(doc: Document) {
    if (!titleLabel) return;
    const current = doc.title;
    if (current !== appliedTitle) baseTitle = current;
    const next = formatInboxDocumentTitle(baseTitle ?? current, titleLabel);
    if (next !== current) doc.title = next;
    // Read back so browser whitespace normalization cannot re-trigger baseTitle capture.
    appliedTitle = doc.title;
  }

  function restoreTitle(doc: Document) {
    titleLabel = null;
    if (baseTitle !== null && doc.title === appliedTitle && doc.title !== baseTitle) {
      doc.title = baseTitle;
    }
    baseTitle = null;
    appliedTitle = null;
  }

  function suppress(node: HTMLLinkElement): boolean {
    const originalRel = node.getAttribute("rel");
    if (originalRel === null) return false;
    const suppressedRel = stripIconRel(originalRel);
    suppressed.set(node, { originalRel, suppressedRel });
    if (suppressedRel === null) node.removeAttribute("rel");
    else node.setAttribute("rel", suppressedRel);
    return true;
  }

  function writeManaged(head: HTMLElement, href: string, type: string) {
    if (managed?.isConnected && managedHref === href) return;
    const link = head.ownerDocument.createElement("link");
    link.setAttribute("rel", "icon");
    link.setAttribute("type", type);
    link.setAttribute("sizes", type === "image/png" ? "64x64" : "any");
    link.setAttribute(MANAGED_ATTRIBUTE, "true");
    link.setAttribute("href", href);
    managed?.remove();
    managed = link;
    managedHref = href;
    // Append last so browsers that prefer the final icon link never fall back
    // to a static icon that Next.js re-inserts during a soft navigation.
    head.append(link);
  }

  function activate(head: HTMLElement) {
    if (active) return;
    active = true;
    for (const node of iconLinks(head)) suppress(node);
    if (typeof MutationObserver === "undefined") return;
    observer = new MutationObserver((records) => {
      if (!active) return;
      let suppressedAny = false;
      for (const record of records) {
        if (record.type === "childList" && record.target === head) {
          for (const removed of record.removedNodes) {
            if (isLinkElement(removed) && removed.parentNode !== head) {
              suppressed.delete(removed);
            }
          }
          for (const added of record.addedNodes) {
            if (isStaticIconLink(added, head) && suppress(added)) {
              suppressedAny = true;
            }
          }
        } else if (record.type === "attributes") {
          const target = record.target;
          if (!isLinkElement(target) || target.parentNode !== head || isManaged(target)) continue;
          if (hasIconRel(target)) {
            if (suppress(target)) suppressedAny = true;
          } else {
            const entry = suppressed.get(target);
            if (entry && target.getAttribute("rel") !== entry.suppressedRel) {
              suppressed.delete(target);
            }
          }
        }
      }
      if (suppressedAny && managed?.parentNode === head && head.lastElementChild !== managed) {
        head.append(managed);
      }
      syncTitle(head.ownerDocument);
    });
    observer.observe(head, {
      attributes: true,
      attributeFilter: ["rel"],
      characterData: true,
      childList: true,
      subtree: true,
    });
  }

  function restore(head: HTMLElement) {
    for (const [node, entry] of suppressed) {
      if (node.parentNode === head && node.getAttribute("rel") === entry.suppressedRel) {
        node.setAttribute("rel", entry.originalRel);
      }
    }
    suppressed.clear();
  }

  function deactivate(head: HTMLElement) {
    active = false;
    generation++;
    observer?.disconnect();
    observer = null;
    restoreTitle(head.ownerDocument);
    restore(head);
    managed?.remove();
    managed = null;
    managedHref = null;
  }

  return {
    async show(label) {
      const doc = getDocument();
      if (!doc) return;
      const head = doc.head;
      activate(head);
      if (label && label !== "0") {
        titleLabel = label;
        syncTitle(doc);
      } else {
        restoreTitle(doc);
      }
      const request = ++generation;
      // Paint the badge synchronously so the tab updates even if canvas
      // rasterization is slow, blocked, or never resolves.
      writeManaged(head, badgedFaviconSvgDataUrl(label), "image/svg+xml");
      const href = await renderBadgedFaviconDataUrl(label);
      if (request !== generation || !active) return;
      writeManaged(head, href, "image/png");
    },
    clear() {
      const doc = getDocument();
      if (!doc || !active) return;
      deactivate(doc.head);
    },
    dispose() {
      const doc = getDocument();
      if (!doc || !active) return;
      deactivate(doc.head);
    },
  };
}
