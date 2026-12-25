import fc from "fast-check";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";

import { BackLink } from "./back-link";
import { createClassStyler, lengthInRem } from "./compiled-classes.fixtures";

let styleOf: Awaited<ReturnType<typeof createClassStyler>>;
beforeAll(async () => {
  styleOf = await createClassStyler();
});

const callerClass = fc.constantFrom(
  "ui-button",
  "underline",
  "underline-offset-4",
  "hover:underline",
  "hover:text-foreground",
  "text-muted",
  "text-[13px]",
  "mb-2",
  "min-h-11",
  "sm:min-h-8",
  "max-sm:-ml-3",
  "max-sm:min-w-11",
  "max-sm:justify-center",
  "rounded-content",
  "h-4",
  "py-0",
  "leading-4",
  "absolute",
  "after:content-['']",
);

describe("BackLink invariants", () => {
  // Fix: 7bad3bff (#1067)
  it("is at least 44px tall to a coarse pointer for every class a caller adds and every screen", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(callerClass, { maxLength: 6 }),
        fc.string(),
        fc.integer({ min: 20, max: 120 }),
        (callerClasses, label, widthRem) => {
          const html = renderToStaticMarkup(
            <BackLink className={callerClasses.join(" ")} href="/back">
              {label}
            </BackLink>,
          );
          const className = html.match(/^<a class="([^"]*)"/)?.[1].replaceAll("&#x27;", "'") ?? "";
          const screen = { coarsePointer: true, widthRem };
          const link = styleOf(className, screen);
          const overlay = styleOf(className, screen, "::after");

          // An absolutely positioned overlay extends the target only if the link contains it.
          const overlayHeight =
            overlay.position === "absolute" && ["absolute", "relative"].includes(link.position)
              ? (lengthInRem(overlay.height) ?? 0)
              : 0;
          const target = Math.max(overlayHeight, lengthInRem(link["min-height"]) ?? 0);
          expect(target * 16).toBeGreaterThanOrEqual(44);
        },
      ),
      { numRuns: 60 },
    );
  });
});
