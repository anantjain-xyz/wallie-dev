import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const stylesheet = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");

describe("AppShell", () => {
  it("keeps dialogs and toasts out of the top and bottom safe areas", () => {
    const dialogRule = stylesheet.match(/\.ui-dialog-content\s*\{([^}]*)\}/u)?.[1];
    const toastRule = stylesheet.match(/\.ui-toast-viewport\s*\{([^}]*)\}/u)?.[1];

    expect(dialogRule).toContain("var(--overlay-gutter-block-start)");
    expect(dialogRule).toContain("var(--overlay-gutter-block-end)");
    expect(toastRule).toContain("var(--overlay-gutter-block-end)");
  });
});
