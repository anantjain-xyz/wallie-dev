// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PortalRootProvider } from "@/components/ui/portal-root";
import { ScorerDraftGuard } from "@/features/factory-scorers/scorer-draft-guard";
import { ScorerForm } from "@/features/factory-scorers/scorer-form";
import { factoryScorerPresets } from "@/lib/factory-scorers/presets";

vi.mock("next/navigation", () => ({
  usePathname: () => "/w/acme/scorers",
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

const preset = factoryScorerPresets.correctness;
const drafts = {
  create: { kind: "create", preset },
  revise: {
    definition: preset.definition,
    expectedRevisionNumber: 1,
    kind: "revise",
    scorerId: "9f300000-0000-4000-8000-000000000003",
  },
} as const;

/** Every refusal the scorer routes answer with; an archived factory is a 409 without a code. */
const refusals = [
  { code: "stale_revision", status: 409 },
  { code: "identifier_in_use", status: 409 },
  { code: undefined, status: 409 },
  { code: undefined, status: 400 },
  { code: undefined, status: 401 },
  { code: undefined, status: 403 },
  { code: undefined, status: 404 },
  { code: undefined, status: 413 },
  { code: undefined, status: 415 },
  { code: undefined, status: 422 },
];

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ScorerForm", () => {
  // Fix: 5a20a509 (#829)
  it.each(
    (["create", "revise"] as const).flatMap((kind) =>
      refusals.map((refusal) => ({ kind, ...refusal })),
    ),
  )(
    "asks for a reload only after a stale revision, and for another identifier only after a used one: $kind, $status $code",
    async ({ code, kind, status }) => {
      const fetch = vi.fn(async () => Response.json({ code, error: "Refused." }, { status }));
      vi.stubGlobal("fetch", fetch);
      render(
        <PortalRootProvider>
          <ScorerDraftGuard factoryId="9f300000-0000-4000-8000-000000000002">
            <ScorerForm
              draft={drafts[kind]}
              factoryId="9f300000-0000-4000-8000-000000000002"
              factoryLabel="Invoices"
              workspaceId="9f300000-0000-4000-8000-000000000001"
              workspaceSlug="acme"
            />
          </ScorerDraftGuard>
        </PortalRootProvider>,
      );
      const rubric = screen.getByRole("textbox", { name: "Rubric" });
      fireEvent.change(rubric, { target: { value: "Does the diff cover the criteria?" } });
      if (kind === "create") {
        fireEvent.change(screen.getByLabelText("Identifier"), { target: { value: "my-scorer" } });
      }
      const save = screen.getByRole("button", {
        name: kind === "create" ? "Create scorer" : "Save revision",
      });

      await act(async () => {
        fireEvent.click(save);
      });

      expect(fetch).toHaveBeenCalledOnce();
      const mustReload = kind === "revise" && code === "stale_revision";
      expect(screen.queryAllByRole("link", { name: "Reload latest revision" })).toHaveLength(
        mustReload ? 1 : 0,
      );
      // Any other refusal leaves the whole form editable, unlike an unconfirmed save.
      if (mustReload) expect(save).toBeDisabled();
      else expect(save).toBeEnabled();
      if (kind === "create") {
        const identifier = screen.getByLabelText("Identifier");
        expect(identifier).toHaveValue("my-scorer");
        expect(identifier.getAttribute("aria-invalid") === "true").toBe(
          code === "identifier_in_use",
        );
      }
      expect(rubric).toHaveValue("Does the diff cover the criteria?");
    },
  );
});
