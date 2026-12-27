import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { LandingPage } from "@/components/landing/landing-page";

describe("LandingPage", () => {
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
  });

  it("server-renders the fictional tour and its configured path without an embedded demo", () => {
    const html = renderToStaticMarkup(createElement(LandingPage));

    const configure = html.slice(html.indexOf('id="configure"'), html.indexOf('id="run"'));
    for (const name of [
      "Claude Code",
      "Codex",
      "Cursor",
      "OpenCode",
      "Pi",
      "E2B",
      "Daytona",
      "Vercel",
    ]) {
      expect(configure).toMatch(
        new RegExp(`<li><svg aria-hidden="true"[^>]*>.*?</svg>${name}</li>`),
      );
    }
    expect(configure).not.toContain("#D97757");
    expect(html).toContain("Open Plan");
    const run = html.slice(html.indexOf('id="run"'), html.indexOf('id="improve"'));
    expect(run).toContain("WEB-585");
    const improve = html.slice(html.indexOf('id="improve"'), html.indexOf('id="start"'));
    expect(improve).toContain("Follow the plan. Write the code and tests.");
    expect(
      Array.from(html.matchAll(/<section[^>]+id="(configure|run|improve)"/g), ([, id]) => id),
    ).toEqual(["configure", "run", "improve"]);
    const issue = html.indexOf('id="issue-title"');
    expect(issue).toBeGreaterThan(html.indexOf('id="run"'));
    expect(issue).toBeLessThan(html.indexOf('id="improve"'));
    expect(html).not.toMatch(/<(iframe|script|form|input|select|textarea)(?:\s|>)/);
  });
});
