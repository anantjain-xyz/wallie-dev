// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { createClassStyler, type Screen } from "@/components/ui/compiled-classes.fixtures";
import { ContentSection, ListRow, SectionPanel } from "@/components/ui/page-sections";

afterEach(cleanup);

let styleOf: Awaited<ReturnType<typeof createClassStyler>>;
beforeAll(async () => {
  styleOf = await createClassStyler();
});

const phone = fc.record<Screen>({
  coarsePointer: fc.boolean(),
  widthRem: fc.integer({ max: 39, min: 18 }),
});
const labels = fc.uniqueArray(fc.stringMatching(/^[a-z]{1,12}( [a-z]{1,12}){0,8}$/), {
  maxLength: 3,
  minLength: 1,
});
const buttons = (names: string[]) =>
  names.map((name) => (
    <button key={name} type="button">
      {name}
    </button>
  ));

describe("page section rows on phones", () => {
  it.each([
    [
      "ContentSection",
      (names: string[]) => (
        <ContentSection actions={buttons(names)} headingId="h" id="s" title="Sources">
          Body
        </ContentSection>
      ),
    ],
    [
      "SectionPanel",
      (names: string[], readOnly: boolean) => (
        <SectionPanel actions={buttons(names)} readOnly={readOnly} title="Prompt revision 3">
          Body
        </SectionPanel>
      ),
    ],
    ["ListRow", (names: string[]) => <ListRow name="Handbook" trailing={buttons(names)} />],
  ])("never lets the actions of a %s grow wider than their row, and wraps them", (_, element) => {
    fc.assert(
      fc.property(phone, labels, fc.boolean(), (on, names, readOnly) => {
        cleanup();
        render(element(names, readOnly));
        const actions = screen.getByRole("button", { name: names[0] }).parentElement!;
        const box = styleOf(actions.className, on);
        expect(box["max-width"]).toBe("100%");
        expect(box["flex-wrap"]).toBe("wrap");
        expect(styleOf(actions.parentElement!.className, on)["flex-wrap"]).toBe("wrap");
      }),
      { numRuns: 25 },
    );
  });
});
