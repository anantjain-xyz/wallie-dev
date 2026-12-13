import { describe, expect, it } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { GitHubDisconnectForm } from "@/features/github/github-disconnect-form";

const WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";

describe("GitHubDisconnectForm", () => {
  it("asks for confirmation and posts only this workspace to the disconnect route", () => {
    const markup = renderToStaticMarkup(
      React.createElement(GitHubDisconnectForm, { workspaceId: WORKSPACE_ID }),
    );

    expect(markup).toMatch(/^<details><summary[^>]*>Disconnect<\/summary>/);
    expect(markup).toMatch(/<form[^>]* action="\/api\/github\/disconnect" method="post">/);
    expect(markup).toContain(`<input type="hidden" name="workspaceId" value="${WORKSPACE_ID}"/>`);
    expect(markup).toContain(
      "Its repository settings are removed. Other workspaces linked to this installation keep their access.",
    );
    expect(markup).toContain(">Confirm disconnect</button>");
  });
});
