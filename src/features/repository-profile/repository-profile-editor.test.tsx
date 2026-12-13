// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import { profile } from "@/features/onboarding/fixtures";
import { RepositoryProfileEditor } from "@/features/repository-profile/repository-profile-editor";

afterEach(cleanup);

describe("RepositoryProfileEditor", () => {
  it("says env key suggestions are names only and points to workspace secrets for values", () => {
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
      "Names only, for reference. Save values in Workspace secrets to pass them to runs.",
    );
  });
});
