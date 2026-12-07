"use client";

import { renderBadgedFaviconDataUrl } from "./inbox-favicon";

const MANAGED_ATTRIBUTE = "data-wallie-inbox-favicon";
const ICON_SELECTOR = 'link[rel~="icon"], link[rel="shortcut icon"]';

type DetachedIcon = { nextSibling: Node | null; node: HTMLLinkElement };

export type InboxFaviconController = {
  show: (label: string) => Promise<void>;
  clear: () => void;
  dispose: () => void;
};

function isManaged(node: Node): node is HTMLLinkElement {
  return (
    typeof HTMLLinkElement !== "undefined" &&
    node instanceof HTMLLinkElement &&
    node.hasAttribute(MANAGED_ATTRIBUTE)
  );
}

function iconLinks(head: HTMLElement) {
  return [...head.querySelectorAll<HTMLLinkElement>(ICON_SELECTOR)].filter(
    (link) => !link.hasAttribute(MANAGED_ATTRIBUTE),
  );
}

/**
 * Owns the dynamic browser-tab icon. Static icon links are detached while a
 * verified badge is displayed and restored exactly when the count clears.
 */
export function createInboxFaviconController(
  getDocument: () => Document | null = () => (typeof document === "undefined" ? null : document),
): InboxFaviconController {
  let managed: HTMLLinkElement | null = null;
  let detached: DetachedIcon[] = [];
  let observer: MutationObserver | null = null;
  let active = false;
  let generation = 0;

  function activate(head: HTMLElement) {
    if (active) return;
    active = true;
    detached = iconLinks(head).map((node) => ({ nextSibling: node.nextSibling, node }));
    for (const { node } of detached) node.remove();
    if (typeof MutationObserver === "undefined") return;
    observer = new MutationObserver((records) => {
      if (!active) return;
      for (const record of records) {
        for (const added of record.addedNodes) {
          if (
            !isManaged(added) &&
            added instanceof HTMLLinkElement &&
            added.matches(ICON_SELECTOR)
          ) {
            added.remove();
          }
        }
      }
    });
    observer.observe(head, { childList: true });
  }

  function restore(head: HTMLElement) {
    for (const { nextSibling, node } of [...detached].reverse()) {
      const anchor = nextSibling?.parentNode === head ? nextSibling : null;
      head.insertBefore(node, anchor);
    }
    detached = [];
  }

  function deactivate(head: HTMLElement) {
    active = false;
    generation++;
    observer?.disconnect();
    observer = null;
    managed?.remove();
    managed = null;
    restore(head);
  }

  return {
    async show(label) {
      const doc = getDocument();
      if (!doc) return;
      const head = doc.head;
      activate(head);
      const request = ++generation;
      const href = await renderBadgedFaviconDataUrl(label);
      if (request !== generation || !active) return;
      if (!managed) {
        managed = doc.createElement("link");
        managed.setAttribute("rel", "icon");
        managed.setAttribute("type", "image/png");
        managed.setAttribute("sizes", "64x64");
        managed.setAttribute(MANAGED_ATTRIBUTE, "true");
        head.append(managed);
      }
      managed.setAttribute("href", href);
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
