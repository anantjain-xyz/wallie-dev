// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import fc from "fast-check";
import { readFileSync } from "node:fs";
import { dirname, relative } from "node:path";
import ts from "typescript";
import { afterEach, describe, expect, it } from "vitest";

import { sourceFiles, sourceRoot } from "@/app/stylesheet.fixtures";
import { LandingPage } from "@/components/landing/landing-page";

afterEach(cleanup);

const FOCUSABLE = "a[href], button, input, select, textarea, summary, [tabindex]";
const isHidden = (element: Element) => element.closest("[hidden]") !== null;
const controls = () =>
  [...document.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (element) => element.tabIndex >= 0 && !isHidden(element),
  );

const pages = new Set(
  sourceFiles(/^page\.tsx$/).map((path) =>
    `/${dirname(relative(`${sourceRoot}/app`, path))}`.replace(/\/\([^)]*\)/g, ""),
  ),
);
/** Whether a link leads to a section of this page, a page the app serves or a secure address. */
function leadsSomewhere(href: string) {
  if (href.startsWith("#")) return document.getElementById(href.slice(1)) !== null;
  const { origin, pathname, protocol } = new URL(href, location.origin);
  return origin === location.origin ? pages.has(pathname) : protocol === "https:";
}

/** What a visitor can perceive: visible text, the station that is pressed, and announcements. */
function perceived() {
  const text = [...document.querySelectorAll("p, h1, h2, h3, h4, li, button, a")]
    .filter((element) => !isHidden(element))
    .map((element) => `${element.getAttribute("aria-pressed")}:${element.textContent}`);
  return text.join("\n");
}

describe("the landing page's example artwork", () => {
  // Fix: ecfc2e61 (#265)
  it("holds no keyboard stop that is decorative or ignores the pointer, and every button and link does something, in every state of the tour", () => {
    fc.assert(
      fc.property(fc.array(fc.nat({ max: 50 }), { maxLength: 12 }), (presses) => {
        cleanup();
        render(<LandingPage />);
        for (const press of [0, ...presses]) {
          const stops = controls();
          for (const stop of stops) {
            const name = stop.outerHTML.slice(0, 160);
            expect(
              stop.closest(".pointer-events-none, [aria-hidden='true'], [inert], [role='img']"),
              name,
            ).toBeNull();
            if (!(stop instanceof HTMLAnchorElement)) {
              expect(stop.tagName, name).toBe("BUTTON");
              continue;
            }
            expect(leadsSomewhere(stop.getAttribute("href")!), `${name} leads nowhere`).toBe(true);
          }
          const buttons = stops.filter(
            (stop) => stop.tagName === "BUTTON" && stop.getAttribute("aria-pressed") !== "true",
          );
          const button = buttons[press % buttons.length]!;
          const before = perceived();
          fireEvent.click(button);
          expect(perceived(), `${button.textContent} does nothing`).not.toBe(before);
        }
      }),
      { numRuns: 20 },
    );
  });
});

describe("Wallie addresses in the interface", () => {
  // Fix: e18ae465 (#230)
  it("name wallie.dev or www.wallie.dev, never another subdomain, in every string and text of the app's source", () => {
    const addresses: { file: string; host: string }[] = [];
    for (const path of sourceFiles(/\.tsx?$/)) {
      const code = readFileSync(path, "utf8");
      if (!code.includes("wallie.dev")) continue;
      const kind = path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
      const visit = (node: ts.Node) => {
        if (
          ts.isStringLiteralLike(node) ||
          ts.isJsxText(node) ||
          ts.isTemplateHead(node) ||
          ts.isTemplateMiddleOrTemplateTail(node)
        )
          // Email addresses are not places in the product.
          for (const [host] of node.text.matchAll(/(?<![\w.@-])(?:[\w-]+\.)*wallie\.dev(?![\w-])/g))
            addresses.push({ file: path, host });
        ts.forEachChild(node, visit);
      };
      visit(ts.createSourceFile(path, code, ts.ScriptTarget.Latest, false, kind));
    }
    expect(addresses.some(({ file }) => file.includes("/components/landing/"))).toBe(true);
    expect(
      addresses.filter(({ host }) => host !== "wallie.dev" && host !== "www.wallie.dev"),
    ).toEqual([]);
  });
});
