// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import fc from "fast-check";
import type { ComponentProps, MouseEvent } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PortalRootProvider } from "@/components/ui/portal-root";
import { factoryScorerPresets } from "@/lib/factory-scorers/presets";

import { ScorerDraftGuard, ScorerDraftLink } from "./scorer-draft-guard";
import { ScorerFactorySelector } from "./scorer-factory-selector";
import { ScorerForm } from "./scorer-form";

const { visit } = vi.hoisted(() => ({ visit: vi.fn<(href: string) => void>() }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/w/acme/scorers",
  useRouter: () => ({ push: (href: string) => visit(href) }),
  useSearchParams: () => new URLSearchParams(),
}));
// Like Next's link: `onNavigate` runs before a same-tab navigation and can stop it.
vi.mock("next/link", () => ({
  default: ({
    href,
    onNavigate,
    ...props
  }: ComponentProps<"a"> & {
    href: string;
    onNavigate?: (event: { preventDefault: () => void }) => void;
  }) => (
    <a
      {...props}
      href={href}
      onClick={(event: MouseEvent) => {
        event.preventDefault();
        if (event.ctrlKey || event.metaKey) return;
        let prevented = false;
        onNavigate?.({ preventDefault: () => (prevented = true) });
        if (!prevented) visit(href);
      }}
    />
  ),
}));

const id = (n: number) => `9f300000-0000-4000-8000-00000000000${n}`;
const preset = factoryScorerPresets.correctness;
const saved = preset.definition.rubric;
const drafts = {
  create: { kind: "create", preset },
  revise: {
    definition: preset.definition,
    expectedRevisionNumber: 1,
    kind: "revise",
    scorerId: id(3),
  },
} as const;
const factories = [2, 6].map((n) => ({
  id: id(n),
  isDefault: n === 2,
  name: n === 2 ? "Invoices" : "Payments",
  slug: `factory-${n}`,
  status: "active" as const,
}));
const LEAVE = {
  back: { href: "/w/acme/scorers", run: () => fireEvent.click(screen.getByText("Back")) },
  factory: {
    href: `/w/acme/scorers?factory=${id(6)}`,
    run: () => {
      fireEvent.click(screen.getByRole("combobox", { name: "Factory" }));
      fireEvent.click(screen.getByRole("option", { name: "Payments" }));
    },
  },
  link: { href: "/w/acme/runs", run: () => fireEvent.click(screen.getByText("Runs")) },
};

const step = fc.record({
  discard: fc.boolean(),
  text: fc.constantFrom("Stricter", "Looser", saved),
  way: fc.constantFrom("back" as const, "factory", "link", "new tab"),
});

afterEach(() => {
  cleanup();
  visit.mockReset();
});

describe("scorer draft guard invariants", () => {
  // Fix: 5a20a509 (#829)
  it("keeps unsaved rubric edits until discarding is confirmed when a guarded scorer link is followed, the factory changes or the page unloads", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("create" as const, "revise"),
        fc.array(step, { maxLength: 5, minLength: 1 }),
        (kind, steps) => {
          visit.mockReset();
          render(
            <PortalRootProvider>
              <ScorerDraftGuard factoryId={id(2)}>
                <ScorerFactorySelector factories={factories} selectedValue={id(2)} />
                <ScorerDraftLink href={LEAVE.link.href}>Runs</ScorerDraftLink>
                <ScorerDraftLink back href={LEAVE.back.href}>
                  Back
                </ScorerDraftLink>
                <ScorerForm
                  draft={drafts[kind]}
                  factoryId={id(2)}
                  factoryLabel="Invoices"
                  workspaceId={id(1)}
                  workspaceSlug="acme"
                />
              </ScorerDraftGuard>
            </PortalRootProvider>,
          );
          let text: string = saved;
          const visited: string[] = [];
          try {
            const rubric = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Rubric" });
            for (const next of steps) {
              text = next.text;
              fireEvent.change(rubric, { target: { value: text } });
              const dirty = text !== saved;
              const unload = new Event("beforeunload", { cancelable: true });
              window.dispatchEvent(unload);
              expect(unload.defaultPrevented).toBe(dirty);
              if (next.way === "new tab") {
                fireEvent.click(screen.getByText("Runs"), { ctrlKey: true });
              } else {
                LEAVE[next.way].run();
                const dialog = screen.queryByRole("alertdialog");
                expect(dialog !== null).toBe(dirty);
                if (dialog) {
                  expect(visit.mock.calls.flat()).toEqual(visited);
                  fireEvent.click(
                    within(dialog).getByRole("button", {
                      name: next.discard ? "Discard changes" : "Keep editing",
                    }),
                  );
                }
                if (!dialog || next.discard) {
                  visited.push(LEAVE[next.way].href);
                  text = saved;
                }
              }
              expect(visit.mock.calls.flat()).toEqual(visited);
              expect(rubric.value).toBe(text);
              expect(screen.queryByRole("alertdialog")).toBeNull();
            }
          } finally {
            cleanup();
          }
        },
      ),
      { numRuns: 30 },
    );
  });
});
