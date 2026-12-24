// @vitest-environment jsdom

import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Button } from "@/components/ui/button";

vi.mock("@/components/ui/glass-kit", () => ({
  GlassCard: () => null,
  GlassLayer: () => <canvas data-testid="glass" />,
  GlassLens: () => null,
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("glass and system preferences", () => {
  it("takes the glass away while reduced transparency or forced colours are on", async () => {
    const query = Object.assign(new EventTarget(), { matches: false });
    vi.stubGlobal("matchMedia", () => query);
    vi.stubGlobal("WebGL2RenderingContext", class {});
    vi.stubGlobal("requestIdleCallback", (run: () => void) => {
      run();
      return 0;
    });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      getExtension: () => null,
      getParameter: () => "A real GPU",
    } as unknown as RenderingContext);
    const set = (matches: boolean) =>
      act(() => {
        query.matches = matches;
        query.dispatchEvent(new Event("change"));
      });

    render(<Button className="ui-button">Save</Button>);
    await waitFor(() => expect(screen.getByTestId("glass")).toBeDefined());

    set(true);
    expect(screen.queryByTestId("glass")).toBeNull();
    expect(screen.getByRole("button", { name: "Save" }).hasAttribute("data-glass-host")).toBe(
      false,
    );

    set(false);
    expect(screen.getByTestId("glass")).toBeDefined();
  });
});
