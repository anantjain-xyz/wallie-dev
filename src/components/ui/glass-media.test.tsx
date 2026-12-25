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

/** A browser with a GPU; returns the media query that asks for no glass. */
function stubGpu() {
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
  return query;
}

describe("glass and system preferences", () => {
  it("takes the glass away while reduced transparency or forced colours are on", async () => {
    const query = stubGpu();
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

describe("glass in repeated rows", () => {
  it("draws the coloured button of a row and leaves its neutral ones to CSS", async () => {
    stubGpu();
    render(
      <ul>
        <li>
          <Button className="ui-button">Move up</Button>
          <Button className="ui-button-primary">Approve</Button>
        </li>
      </ul>,
    );
    await waitFor(() => expect(screen.getAllByTestId("glass")).toHaveLength(1));
    expect(screen.getByRole("button", { name: "Approve" }).querySelector("canvas")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Move up" }).querySelector("canvas")).toBeNull();
  });
});

describe("glass in floating surfaces", () => {
  it("leaves the neutral buttons of a dialog to CSS, so the page does not show in them", async () => {
    stubGpu();
    render(
      <div data-glass-skip="">
        <Button className="ui-button">Cancel</Button>
        <Button className="ui-button-primary">Save</Button>
      </div>,
    );
    await waitFor(() => expect(screen.getAllByTestId("glass")).toHaveLength(1));
    expect(screen.getByRole("button", { name: "Save" }).querySelector("canvas")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Cancel" }).querySelector("canvas")).toBeNull();
  });
});
