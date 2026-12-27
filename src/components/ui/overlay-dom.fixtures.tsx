import { cleanup, render } from "@testing-library/react";
import fc from "fast-check";
import type { ReactNode } from "react";
import { afterEach, beforeEach, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";

/** Browser APIs that Radix and the overlay primitives call and jsdom does not have. */
export function setUpOverlayDom() {
  beforeEach(() => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        disconnect() {}
        observe() {}
        unobserve() {}
      },
    );
    vi.stubGlobal("PointerEvent", MouseEvent);
    vi.stubGlobal("matchMedia", (media: string) => ({
      addEventListener() {},
      matches: media.includes("reduce"),
      media,
      removeEventListener() {},
    }));
    Object.assign(HTMLElement.prototype, {
      hasPointerCapture: () => false,
      releasePointerCapture() {},
      scrollIntoView() {},
      setPointerCapture() {},
    });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
}

export function renderWithOverlays(children: ReactNode) {
  return render(<OverlayProvider>{children}</OverlayProvider>);
}

/** Content around a control: how deeply it is nested and how many controls sit beside it. */
export const pageAround = fc.record({
  after: fc.integer({ max: 3, min: 0 }),
  before: fc.integer({ max: 3, min: 0 }),
  depth: fc.integer({ max: 4, min: 0 }),
});
export type PageAround = { after: number; before: number; depth: number };

/** Renders on a clean document, so a failed property run cannot leak into the next one. */
export function renderInPage(control: ReactNode, { after, before, depth }: PageAround) {
  cleanup();
  const neighbours = (side: string, count: number) =>
    Array.from({ length: count }, (_, index) => (
      <button key={`${side}-${index}`} type="button">
        {side} {index}
      </button>
    ));
  let page = (
    <>
      {neighbours("before", before)}
      {control}
      {neighbours("after", after)}
    </>
  );
  for (let level = 0; level < depth; level += 1)
    page = (
      <section>
        <p>level {level}</p>
        {page}
      </section>
    );
  return render(
    <OverlayProvider>
      <main>{page}</main>
      <aside>
        <a href="/elsewhere">Elsewhere</a>
      </aside>
    </OverlayProvider>,
  );
}

const isHidden = (element: Element) =>
  element.closest('[aria-hidden="true"], [inert], [data-aria-hidden="true"]') !== null;

/** Elements people can perceive and operate right now. */
export function exposedElements() {
  return [...document.body.querySelectorAll("*")].filter((element) => !isHidden(element));
}

/** The elements of an earlier `exposedElements()` that are hidden or inert now. */
export function newlyHidden(exposed: readonly Element[]) {
  return exposed.filter((element) => element.isConnected && isHidden(element));
}
