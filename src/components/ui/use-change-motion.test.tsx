// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { useChangeMotion } from "./use-change-motion";

const descriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "animate");
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  if (descriptor) Object.defineProperty(HTMLElement.prototype, "animate", descriptor);
  else Reflect.deleteProperty(HTMLElement.prototype, "animate");
});

function Content({ identity }: { identity: string | null }) {
  return <div ref={useChangeMotion<HTMLDivElement>(identity)} />;
}

it("skips the first resolved state and refreshes but animates every later change", () => {
  const animate = vi.fn(() => ({ cancel: vi.fn() }));
  Object.defineProperty(HTMLElement.prototype, "animate", { configurable: true, value: animate });
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const view = render(<Content identity={null} />);
  view.rerender(<Content identity="queued" />);
  expect(animate).not.toHaveBeenCalled();
  view.rerender(<Content identity="running" />);
  view.rerender(<Content identity="running" />);
  expect(animate).toHaveBeenCalledOnce();
  view.rerender(<Content identity="ready" />);
  expect(animate).toHaveBeenCalledTimes(2);
});
