import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { LandingPage } from "@/components/landing/landing-page";

describe("LandingPage", () => {
  it("offers hosted and self-hosted entry points with setup expectations", () => {
    const html = renderToStaticMarkup(createElement(LandingPage));

    expect(html.match(/<h1(?:\s|>)/g)).toHaveLength(1);
    expect(html).toContain("Self-improving software factory</h1>");
    expect(html).toContain("Make your own software factory</h2>");
    expect(html).toContain('href="/login"');
    expect(html).toContain("Sign in to Wallie");
    expect(html).toContain(">Sign in <span");
    expect(html).not.toContain("See setup options");
    expect(html).not.toContain("Get started");
    expect(html).toContain("docs/deployment/self-hosting.md");
    expect(html).toContain("To set up a hosted workspace");
    expect(html).toContain("agent credentials");
    expect(html).toContain("Linear is optional");
    expect(html).not.toMatch(/All work orders and results are fictional|Destinations: Wallie/);
  });

  it("brands the masthead and footer with the animated Wallie in its hello pose", () => {
    const html = renderToStaticMarkup(createElement(LandingPage));

    const brands = Array.from(
      html.matchAll(/<a[^>]+aria-label="Wallie, back to top"[^>]*>([\s\S]*?)<\/a>/g),
      ([, inner]) => inner ?? "",
    );
    expect(brands).toHaveLength(2);
    for (const brand of brands) {
      expect(brand).toMatch(
        /<svg[^>]+aria-hidden="true"[^>]+data-wallie=""[^>]+data-wallie-mood="hello"/,
      );
      expect(brand).toContain("<span>Wallie</span>");
    }
    expect(html.match(/data-wallie-mood="hello"/g)).toHaveLength(2);
    expect(html).not.toContain("data-wallie-mark");
  });

  it("server-renders the fictional tour and its configured path without an embedded demo", () => {
    const html = renderToStaticMarkup(createElement(LandingPage));

    expect(html).toContain("Set up a factory for your coding agents.");
    expect(html).toContain("Read the setup receipt");
    expect(html).toContain("Open Plan");
    const run = html.slice(html.indexOf('id="run"'), html.indexOf('id="improve"'));
    expect(run).toContain("WEB-585");
    expect(run).not.toMatch(
      /interactive example|work order|WO–|R07|Follow the evidence|check evidence|<details|<blockquote/i,
    );
    expect(html).toContain(
      "The review note on 024 is a lead, not a failed check or scorer result.",
    );
    expect(html).toContain("Example comparison / Before adoption");
    expect(html).toContain("Two illustrative rows don’t qualify a revision.");
    expect(html).toContain("Not a default:");
    expect(html).toContain("Without benchmark setup");
    expect(
      Array.from(html.matchAll(/<section[^>]+id="(configure|run|improve)"/g), ([, id]) => id),
    ).toEqual(["configure", "run", "improve"]);
    const issue = html.indexOf('id="issue-title"');
    expect(issue).toBeGreaterThan(html.indexOf('id="run"'));
    expect(issue).toBeLessThan(html.indexOf('id="improve"'));
    expect(html).not.toMatch(/<(iframe|script|form|input|select|textarea)(?:\s|>)/);
  });
});
