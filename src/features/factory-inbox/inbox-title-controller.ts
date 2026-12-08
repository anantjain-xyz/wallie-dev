"use client";

import { siteConfig } from "@/lib/site-config";
import { formatFaviconBadgeCount } from "./inbox-favicon";

const BRAND_SEPARATOR = /^\s+[—–·|-]\s+/;

export type InboxTitleController = {
  show: (label: string) => void;
  clear: () => void;
  dispose: () => void;
};

export function formatInboxTitleCount(total: number): string | null {
  const label = formatFaviconBadgeCount(total);
  return label === "0" ? null : label;
}

export function formatInboxDocumentTitle(baseTitle: string, label: string | null): string {
  if (!label || !baseTitle.trim()) return baseTitle;
  const brand = siteConfig.name;
  if (baseTitle === brand) return `${brand} (${label})`;
  if (baseTitle.startsWith(brand)) {
    const rest = baseTitle.slice(brand.length);
    if (BRAND_SEPARATOR.test(rest)) {
      return `${brand} (${label})${rest}`;
    }
  }
  return `(${label}) ${baseTitle}`;
}

/**
 * Owns the pending inbox count in `document.title` (e.g. `Wallie (1) — ...`).
 * Tracks the unbadged title across soft navigations and avoids overwriting a
 * new route's title if Next.js updates it before unmount cleanup runs.
 */
export function createInboxTitleController(
  getDocument: () => Document | null = () => (typeof document === "undefined" ? null : document),
): InboxTitleController {
  let activeLabel: string | null = null;
  let baseTitle: string | null = null;
  let appliedTitle: string | null = null;
  let headObserver: MutationObserver | null = null;
  let titleObserver: MutationObserver | null = null;
  let observedTitleNode: HTMLTitleElement | null = null;

  function syncTitle(doc: Document) {
    if (activeLabel === null) return;
    const current = doc.title;
    if (current !== appliedTitle) {
      baseTitle = current;
    }
    const next = formatInboxDocumentTitle(baseTitle ?? current, activeLabel);
    if (next !== current) {
      doc.title = next;
    }
    // Read back after assignment so whitespace normalization by the browser
    // cannot cause the observer to treat our own write as an external change.
    appliedTitle = doc.title;
  }

  function attachTitleObserver(doc: Document) {
    if (typeof MutationObserver === "undefined") return;
    const titleNode = doc.head?.querySelector("title") ?? null;
    if (titleNode === observedTitleNode) return;
    titleObserver?.disconnect();
    titleObserver = null;
    observedTitleNode = titleNode;
    if (!titleNode) return;
    titleObserver = new MutationObserver(() => {
      syncTitle(doc);
    });
    titleObserver.observe(titleNode, {
      characterData: true,
      childList: true,
      subtree: true,
    });
  }

  function ensureObservers(doc: Document) {
    if (typeof MutationObserver === "undefined" || !doc.head) return;
    if (!headObserver) {
      headObserver = new MutationObserver(() => {
        attachTitleObserver(doc);
        syncTitle(doc);
      });
      headObserver.observe(doc.head, { childList: true });
    }
    attachTitleObserver(doc);
  }

  function deactivate(doc: Document | null) {
    activeLabel = null;
    headObserver?.disconnect();
    headObserver = null;
    titleObserver?.disconnect();
    titleObserver = null;
    observedTitleNode = null;
    if (doc && baseTitle !== null && doc.title === appliedTitle && doc.title !== baseTitle) {
      doc.title = baseTitle;
    }
    baseTitle = null;
    appliedTitle = null;
  }

  return {
    show(label) {
      const doc = getDocument();
      if (!doc) return;
      if (!label) {
        deactivate(doc);
        return;
      }
      activeLabel = label;
      syncTitle(doc);
      ensureObservers(doc);
    },
    clear() {
      if (activeLabel === null && appliedTitle === null) return;
      deactivate(getDocument());
    },
    dispose() {
      if (activeLabel === null && appliedTitle === null) return;
      deactivate(getDocument());
    },
  };
}
