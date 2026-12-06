import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ShortcutHint } from "@/components/ui/shortcut-hint";

describe("ShortcutHint", () => {
  it("renders decorative keycaps for each key in a chord", () => {
    const html = renderToStaticMarkup(<ShortcutHint keys={["G", "I"]} />);
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain(">G</kbd>");
    expect(html).toContain(">I</kbd>");
  });

  it("hides inline hints on narrow and touch viewports by default", () => {
    const html = renderToStaticMarkup(<ShortcutHint keys={["C"]} />);
    expect(html).toContain("hidden sm:inline-flex pointer-coarse:hidden");
  });

  it("keeps always-visible hints rendered at every width", () => {
    const html = renderToStaticMarkup(<ShortcutHint alwaysVisible keys={["?"]} tone="dialog" />);
    expect(html).not.toContain("hidden sm:inline-flex");
    expect(html).toContain("font-mono");
    expect(html).toContain("border-border-strong");
  });

  it("switches keycap tones for primary and control surfaces", () => {
    expect(renderToStaticMarkup(<ShortcutHint keys={["C"]} tone="on-primary" />)).toContain(
      "bg-current/15",
    );
    expect(renderToStaticMarkup(<ShortcutHint keys={["C"]} tone="on-control" />)).toContain(
      "bg-control-muted",
    );
  });

  it("exposes the binding as accessible text in informational mode", () => {
    const html = renderToStaticMarkup(<ShortcutHint accessible keys={["G", "I"]} />);
    expect(html).not.toMatch(/^<span aria-hidden="true"/u);
    expect(html).toContain("G then I");
    expect(html).toContain("sr-only");
  });
});
