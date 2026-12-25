// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import { profile } from "@/features/onboarding/fixtures";
import { RepositoryProfileEditor } from "@/features/repository-profile/repository-profile-editor";
import type { RepositoryProfileState } from "@/lib/repo-inference/contracts";

afterEach(cleanup);

const empty = {
  buildCommand: null,
  envKeySuggestions: [],
  frameworkHints: [],
  installCommand: null,
  languageHints: [],
  packageManager: null,
  testCommand: null,
} satisfies Partial<RepositoryProfileState>;

describe("RepositoryProfileEditor", () => {
  it("says env key suggestions are names only, with a limit, and points to workspace secrets for values", () => {
    render(
      <OverlayProvider>
        <RepositoryProfileEditor
          canManage
          isAnalyzing={false}
          isSaving={false}
          onChange={vi.fn()}
          onInfer={vi.fn()}
          onSave={vi.fn()}
          profile={profile("repo-1", { envKeySuggestions: ["DATABASE_URL"] })}
        />
      </OverlayProvider>,
    );

    const field = screen.getByRole("textbox", { name: /Env key suggestions/ });
    expect(field).toHaveValue("DATABASE_URL");
    expect(field.closest("label")).toHaveTextContent(
      "Names only, for reference, up to 120. Save values in Workspace secrets to pass them to runs.",
    );
  });

  function renderEditable() {
    const saved: { current: RepositoryProfileState } = { current: profile("repo-1", empty) };
    function Example() {
      const [draft, setDraft] = useState(saved.current);
      saved.current = draft;
      return (
        <OverlayProvider>
          <RepositoryProfileEditor
            canManage
            isAnalyzing={false}
            isSaving={false}
            onCancel={() => setDraft(profile("repo-1", { ...empty, installCommand: "npm ci" }))}
            onChange={setDraft}
            onInfer={vi.fn()}
            onSave={vi.fn()}
            profile={draft}
          />
        </OverlayProvider>
      );
    }
    render(<Example />);
    return saved;
  }

  it.each([
    ["Package manager", "packageManager"],
    ["Install command", "installCommand"],
    ["Build command", "buildCommand"],
    ["Test command", "testCommand"],
  ] as const)("keeps the spaces typed into %s", async (label, key) => {
    const user = userEvent.setup();
    const saved = renderEditable();
    const field = screen.getByRole("textbox", { name: label });

    await user.type(field, " npm run  build ");
    expect(field).toHaveValue(" npm run  build ");
    expect(saved.current[key]).toBe("npm run  build");

    await user.tab();
    expect(field).toHaveValue("npm run  build");
  });

  it.each([
    ["Language hints", "languageHints"],
    ["Framework hints", "frameworkHints"],
    [/Env key suggestions/, "envKeySuggestions"],
  ] as const)("keeps the separators typed into %s", async (label, key) => {
    const user = userEvent.setup();
    const saved = renderEditable();
    const field = screen.getByRole("textbox", { name: label });

    await user.type(field, "ONE, TWO{Enter}THREE{Enter}");
    expect(field).toHaveValue("ONE, TWO\nTHREE\n");
    expect(saved.current[key]).toEqual(["ONE", "TWO", "THREE"]);

    await user.tab();
    expect(field).toHaveValue("ONE\nTWO\nTHREE");
  });

  it("keeps the typed text while the window loses focus", async () => {
    const user = userEvent.setup();
    const saved = renderEditable();
    const field = screen.getByRole("textbox", { name: /Env key suggestions/ });

    await user.type(field, "DATABASE_URL{Enter}");
    // Switching tab or window blurs the field without changing the active element.
    fireEvent.blur(field);
    expect(field).toHaveFocus();
    await user.keyboard("API_KEY");

    expect(field).toHaveValue("DATABASE_URL\nAPI_KEY");
    expect(saved.current.envKeySuggestions).toEqual(["DATABASE_URL", "API_KEY"]);
  });

  it("shows a value replaced elsewhere instead of the typed text", async () => {
    const user = userEvent.setup();
    renderEditable();
    const field = screen.getByRole("textbox", { name: "Install command" });

    await user.type(field, "npm install ");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(field).toHaveValue("npm ci");
  });
});
