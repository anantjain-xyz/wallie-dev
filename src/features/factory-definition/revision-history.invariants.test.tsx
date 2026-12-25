// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { useState } from "react";
import { afterEach, expect, it } from "vitest";

import type {
  FactoryEditorActivation,
  FactoryEditorDocument,
} from "@/lib/factory-definitions/editor-contracts";

import { FactoryRevisionHistory } from "./revision-history";

const id = (group: number, index: number) =>
  `00000000-0000-4000-8000-${String(group * 1000 + index).padStart(12, "0")}`;
const createdAt = "2026-11-15T20:00:00Z";

/** Newest first, as the history is listed. `revisions[i]` is the revision release i + 1 activated. */
const historyOf = (revisions: number[]) =>
  revisions
    .map(
      (revision, index): FactoryEditorActivation => ({
        id: id(1, index),
        revisionId: id(2, revision),
        activationNumber: index + 1,
        previousActivationNumber: index || null,
        createdAt,
      }),
    )
    .reverse();

function History({ activations }: { activations: FactoryEditorActivation[] }) {
  const [selected, setSelected] = useState<FactoryEditorActivation | null>(null);
  return (
    <FactoryRevisionHistory
      activationEligible={false}
      activations={activations}
      activeActivationNumber={activations[0].activationNumber}
      activeRevisionId={activations[0].revisionId}
      busy={false}
      canManage
      nextBeforeActivationNumber={null}
      onLoadMore={() => undefined}
      onRollback={() => undefined}
      onSelect={setSelected}
      revisionHref={() => "#revision"}
      selectedActivationNumber={selected?.activationNumber}
      selectedDocument={
        selected &&
        ({
          id: selected.revisionId,
          kind: "revision",
          digest: "d".repeat(64),
          createdAt,
          sourceDraftId: null,
          source: {},
          bundle: {},
        } as unknown as FactoryEditorDocument)
      }
      selectedRevisionId={selected?.revisionId ?? null}
      sourceDraftHref={() => "#draft"}
    />
  );
}

const row = (activationNumber: number) =>
  screen.getByRole("button", { name: new RegExp(`^Release #${activationNumber},`) });

afterEach(cleanup);

// Fix: 8651bc23 (#749)
it("marks exactly the selected release as pressed, also when releases share a revision", () => {
  fc.assert(
    fc.property(
      fc
        .array(fc.integer({ min: 0, max: 2 }), { minLength: 1, maxLength: 5 })
        // Roll back to a revision that is already in the history.
        .chain((revisions) =>
          fc.constantFrom(...revisions).map((repeated) => [...revisions, repeated]),
        ),
      (revisions) => {
        // A failed run leaves its page behind, which would mislead shrinking.
        cleanup();
        const view = render(<History activations={historyOf(revisions)} />);
        const numbers = revisions.map((_, index) => index + 1);
        const pressed = () =>
          numbers.filter((number) => row(number).getAttribute("aria-pressed") === "true");
        expect(pressed()).toEqual([]);
        for (const number of numbers) {
          fireEvent.click(row(number));
          expect(pressed()).toEqual([number]);
        }
        view.unmount();
      },
    ),
    { numRuns: 15 },
  );
});
