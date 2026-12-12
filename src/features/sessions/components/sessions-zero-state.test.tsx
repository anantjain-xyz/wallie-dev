import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SessionsZeroState } from "@/features/sessions/components/sessions-zero-state";

function renderZeroState(
  variant: "archived" | "first-run",
  {
    canManageSetup,
    onboarding = null,
  }: Pick<Parameters<typeof SessionsZeroState>[0], "canManageSetup"> & {
    onboarding?: Parameters<typeof SessionsZeroState>[0]["onboarding"];
  } = {},
) {
  return renderToStaticMarkup(
    createElement(SessionsZeroState, {
      canManageSetup,
      newSessionHref: "/w/acme?create=1",
      onboarding,
      variant,
      workspaceSlug: "acme",
    }),
  );
}

const incomplete = { currentStep: "repository", status: "in_progress" } as const;

describe("SessionsZeroState", () => {
  it("uses first-time copy when the workspace has never had a session", () => {
    const html = renderZeroState("first-run");

    expect(html).toContain("No sessions yet");
    expect(html).toContain("Start from a prompt.");
    expect(html).not.toContain("archived");
  });

  it("uses returning-workspace copy when every session is archived", () => {
    const html = renderZeroState("archived");

    expect(html).toContain("Everything’s neatly archived");
    expect(html).toContain("Everything’s neatly archived.");
    expect(html).not.toContain("No sessions yet");
  });

  it("makes Resume setup the primary action while setup is incomplete", () => {
    const html = renderZeroState("first-run", { onboarding: incomplete });

    expect(html).toMatch(
      /<a class="ui-button-primary[^"]*" href="\/w\/acme\/onboarding">Resume setup<\/a>/u,
    );
    expect(html).not.toContain("New session");
  });

  it("offers members View setup instead of Resume setup", () => {
    const html = renderZeroState("first-run", { canManageSetup: false, onboarding: incomplete });

    expect(html).toContain("View setup");
    expect(html).not.toContain("Resume setup");
  });
});
