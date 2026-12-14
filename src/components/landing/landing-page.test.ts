import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { LandingPage } from "@/components/landing/landing-page";

describe("LandingPage", () => {
  it("offers hosted and self-hosted entry points with setup expectations", () => {
    const html = renderToStaticMarkup(createElement(LandingPage));

    expect(html.match(/<h1(?:\s|>)/g)).toHaveLength(1);
    expect(html).toContain("Self-improving software factory</h1>");
    expect(html).not.toContain("The Wallie factory tour");
    expect(html).toContain("Make your own software factory</h2>");
    expect(html).toContain('href="/login"');
    expect(html).toContain('href="/login?mode=signup"');
    expect(html).toContain("Use the hosted version, or self-host it.");
    expect(html).toContain("Use wallie.dev</h3>");
    expect(html).toContain(
      "Sign up with your email, then connect your GitHub repository, sandbox and coding agent.",
    );
    expect(html).toContain("Run it yourself</h3>");
    expect(html).toContain("Deploy Wallie on your own Vercel and Supabase.");
    expect(html).toContain("docs/deployment/self-hosting.md");
    expect(html).not.toContain("See setup options");
    expect(html).not.toContain("Get started");
    expect(html).not.toContain("Sign in to Wallie");
    const start = html.slice(html.indexOf('id="start"'), html.indexOf("</main>"));
    expect(start).not.toMatch(/optional|To set up a hosted workspace/i);
    const mast = html.slice(html.indexOf("<header"), html.indexOf("</header>"));
    expect(mast).toMatch(/>Sign in<\/a>/);
    expect(mast).toMatch(/>Sign up<\/a>/);
    expect(mast).not.toContain("↗");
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
    const configure = html.slice(html.indexOf('id="configure"'), html.indexOf('id="run"'));
    expect(configure).toContain("Set it up once. Wallie follows it for every task.");
    for (const step of ["Connect a repo", "Add stages", "Pick reviewers"]) {
      expect(configure).toContain(`<h3>${step}</h3>`);
    }
    expect(configure).toContain("Bring your own agent");
    expect(configure).toContain("Bring your own sandbox");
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
    expect(configure).not.toMatch(
      /Release CLI|Factory definition plate|Illustrative|R07|Runtime|Run limits|receipt|Starting point|<details/i,
    );
    expect(html).toContain("Open Plan");
    const run = html.slice(html.indexOf('id="run"'), html.indexOf('id="improve"'));
    expect(run).toContain("WEB-585");
    expect(run).not.toMatch(
      /interactive example|work order|WO–|R07|Follow the evidence|check evidence|<details|<blockquote/i,
    );
    const improve = html.slice(html.indexOf('id="improve"'), html.indexOf('id="start"'));
    expect(improve).toContain("Every run should improve your factory.</h2>");
    expect(improve).toContain(
      "Find a failure that keeps coming back, fix the prompt once, and every new run starts from the fix.",
    );
    for (const step of ["01 / Find", "02 / Change", "03 / Test", "04 / Adopt"]) {
      expect(improve).toContain(step);
    }
    for (const issue of ["WEB-562", "WEB-571", "WEB-578", "WEB-585", "WEB-590"]) {
      expect(improve).toContain(issue);
    }
    expect(improve).toContain("Follow the plan. Write the code and tests.");
    expect(improve).toContain("Write a test for every new behavior.");
    expect(improve).not.toMatch(
      /Change order|receipt|R0[78]|To qualify|Not a default|Without benchmark|WO–|illustrative|<details|<button/i,
    );
    expect(
      Array.from(html.matchAll(/<section[^>]+id="(configure|run|improve)"/g), ([, id]) => id),
    ).toEqual(["configure", "run", "improve"]);
    const issue = html.indexOf('id="issue-title"');
    expect(issue).toBeGreaterThan(html.indexOf('id="run"'));
    expect(issue).toBeLessThan(html.indexOf('id="improve"'));
    expect(html).not.toMatch(/<(iframe|script|form|input|select|textarea)(?:\s|>)/);
  });
});
