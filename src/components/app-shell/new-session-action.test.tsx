import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { NewSessionButton } from "@/components/app-shell/new-session-action";

const baseProps = {
  onOpen: () => undefined,
  pathname: "/w/acme-corp",
  userId: "user-1",
  workspaceId: "workspace-1",
};

describe("NewSessionButton shortcut discoverability", () => {
  it("exposes the C binding and renders a decorative keycap when enabled", () => {
    const html = renderToStaticMarkup(<NewSessionButton {...baseProps} appearance="primary" />);
    expect(html).toContain('aria-label="New session"');
    expect(html).toContain('aria-keyshortcuts="c"');
    expect(html).toContain(">C</kbd>");
  });

  it("omits the binding and keycap when disabled", () => {
    const html = renderToStaticMarkup(
      <NewSessionButton {...baseProps} appearance="primary" disabledReason="Finish setup" />,
    );
    expect(html).toContain('aria-label="New session"');
    expect(html).not.toContain('aria-keyshortcuts="c"');
    expect(html).not.toContain("<kbd");
  });
});
