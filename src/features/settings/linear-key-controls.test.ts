import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { LinearKeyControls } from "@/features/settings/linear-key-controls";

describe("LinearKeyControls", () => {
  it("renders the save-key state when no Linear key is configured", () => {
    const html = renderToStaticMarkup(
      createElement(LinearKeyControls, {
        canManage: true,
        linearSecret: null,
        workspaceId: "00000000-0000-4000-8000-000000000001",
      }),
    );

    expect(html).toContain("Linear API key");
    expect(html).toContain('placeholder="lin_api_…"');
    expect(html).toContain('type="password"');
    expect(html).toContain("Save and test key");
  });

  it("renders the preview, a test action and a replacement input when a key is configured", () => {
    const html = renderToStaticMarkup(
      createElement(LinearKeyControls, {
        canManage: true,
        linearSecret: {
          id: "secret-1",
          key: "LINEAR_API_KEY",
          updatedAt: "2026-05-16T18:00:00.000Z",
          valuePreview: "••••1234",
        },
        workspaceId: "00000000-0000-4000-8000-000000000001",
      }),
    );

    expect(html).toContain("Test key");
    expect(html).toContain("••••1234");
    expect(html).toContain("Replace Linear API key");
    expect(html).toContain('placeholder="lin_api_…"');
    expect(html).toContain('type="password"');
    expect(html).toContain("Replace and test key");
  });
});
