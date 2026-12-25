// @vitest-environment jsdom
import { readFileSync } from "node:fs";

import fc from "fast-check";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { loadStylesheet, sourceRoot, toPixels, type Stylesheet } from "@/app/stylesheet.fixtures";
import {
  BOT_CARD_OUTCOMES,
  BOT_SESSION_ACTIONS,
  BOT_SESSION_TEXT_ACTIONS,
} from "@/lib/bots/contracts";

import { BotCardView } from "./bot-card";
import { testCard, testCardMessage, testNewSessionCard, testResolution } from "./bot-card.fixtures";

vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));

let styles: Stylesheet;
beforeAll(async () => {
  const source = readFileSync(`${sourceRoot}/features/bots/bot-card.tsx`, "utf8");
  styles = await loadStylesheet(new Set(source.split(/[\s"'`]+/)));
}, 60_000);

const text = fc.string({ minLength: 1 }).filter((value) => value.trim() !== "");
/** A card that carries text, however it ended. */
const endedCard = fc.record({
  card: fc.oneof(
    fc
      .record({
        action: fc.constantFrom(...BOT_SESSION_ACTIONS, ...BOT_SESSION_TEXT_ACTIONS),
        text,
      })
      .map((input) => testCard(input.action, { text: input.text })),
    text.map((prompt) => testNewSessionCard({ input: { prompt, title: "CSV export" } })),
  ),
  end: fc.oneof(
    fc.record({ outcome: fc.constantFrom(...BOT_CARD_OUTCOMES), sentText: fc.option(text) }),
    fc.constantFrom("closed" as const, "expired" as const),
  ),
});
const NOW = Date.parse("2026-12-19T10:10:00.000Z");
const LINE_PX = 20;

/** The inline buttons in the result line of an ended card. */
function resultLineButtons({
  card,
  end,
}: typeof endedCard extends fc.Arbitrary<infer Ended> ? Ended : never) {
  const message = testCardMessage(card);
  // In the document, so theme variables declared on the root resolve.
  document.body.innerHTML = renderToStaticMarkup(
    <BotCardView
      botName="Wallie"
      closed={end === "closed"}
      createdPath={null}
      edit={undefined}
      local={undefined}
      message={message}
      now={end === "expired" ? Date.parse(card.expiresAt) : NOW}
      onConfirm={() => {}}
      onDismiss={() => {}}
      onEdit={() => {}}
      onRetryRecord={() => {}}
      resolution={
        typeof end === "string"
          ? null
          : testResolution(message.id, end.outcome, 3, null, end.sentText).resolution
      }
      rowKey="card"
    />,
  );
  return [...document.body.querySelectorAll<HTMLElement>("p[role=status] button")];
}

describe("bot card invariants", () => {
  // Fix: d54cc9d3 (#1315)
  it("keeps every button inside an ended card's result line no taller than the line on touch and narrow screens", () => {
    fc.assert(
      fc.property(
        endedCard,
        fc.oneof(
          fc.record({
            coarsePointer: fc.constant(true),
            width: fc.integer({ min: 320, max: 1600 }),
          }),
          fc.record({ coarsePointer: fc.boolean(), width: fc.integer({ min: 320, max: 767 }) }),
        ),
        (ended, screen) => {
          const buttons = resultLineButtons(ended);
          expect(buttons).toHaveLength(1);
          for (const button of buttons) {
            const pixels = (...props: string[]) =>
              toPixels(styles.value(button, props, screen) ?? "0", screen);
            const target = pixels("min-height");
            expect(target).toBeGreaterThanOrEqual(44);
            expect(
              target +
                pixels("margin-top", "margin-block", "margin") +
                pixels("margin-bottom", "margin-block", "margin"),
            ).toBeLessThanOrEqual(LINE_PX);
          }
        },
      ),
      { numRuns: 60 },
    );
  });
});
