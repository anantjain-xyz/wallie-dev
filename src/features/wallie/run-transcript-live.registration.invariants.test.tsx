// @vitest-environment jsdom

import { vi } from "vitest";

// Fix: d29e71d3 (#997)
// Runs every transcript test again with the live registration made after the first render returns.
vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();
  const registers = (value: unknown) =>
    typeof value === "object" && value !== null && "register" in value;
  const useEffect: typeof react.useEffect = (effect, dependencies) =>
    react.useEffect(() => {
      if (!dependencies?.some(registers)) return effect();
      let cleanup: ReturnType<typeof effect>;
      const timer = setTimeout(() => {
        cleanup = effect();
      }, 0);
      return () => {
        clearTimeout(timer);
        cleanup?.();
      };
    }, dependencies);
  return { ...react, useEffect };
});

await import("./run-transcript-live.client.test");
