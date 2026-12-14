// @vitest-environment jsdom

import { act, cleanup, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import axe from "axe-core";
import { afterEach, describe, expect, it } from "vitest";

import { LandingPage } from "@/components/landing/landing-page";

afterEach(() => {
  cleanup();
});

describe("LandingPage accessibility", () => {
  it("has no detectable axe violations and names the artwork and session controls", async () => {
    const { container } = render(<LandingPage />);
    const results = await act(() =>
      axe.run(container, { rules: { "color-contrast": { enabled: false } } }),
    );

    expect(results.violations).toEqual([]);
    const cutaway = screen.getByRole("img", {
      name: "Cutaway drawing of the Wallie software factory",
    });
    expect(cutaway).toHaveAccessibleDescription(
      /A terminal and drafting bench feed a roller conveyor/,
    );
    const stations = within(screen.getByRole("group", { name: "Session stations" }));
    expect(stations.getAllByRole("button")).toHaveLength(4);
    expect(stations.getByRole("button", { name: "Intake", pressed: true })).toHaveAttribute(
      "aria-controls",
      "station-intake",
    );
    expect(screen.queryAllByRole("textbox")).toHaveLength(0);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      /^Self-improving software factory$/,
    );
  });

  it("keeps the header and footer outside the landing skip target", () => {
    render(<LandingPage />);

    const main = screen.getByRole("main");
    expect(main).toHaveAttribute("id", "main-content");
    expect(main).toHaveAttribute("tabindex", "-1");
    expect(main).not.toContainElement(screen.getByRole("banner"));
    expect(main).not.toContainElement(screen.getByRole("contentinfo"));
    expect(within(main).getByRole("link", { name: "Sign up" })).toHaveAttribute(
      "href",
      "/login?mode=signup",
    );

    const banner = within(screen.getByRole("banner"));
    const headerSignIn = banner.getByRole("link", { name: "Sign in" });
    const headerSignUp = banner.getByRole("link", { name: "Sign up" });
    expect(headerSignIn).toHaveAttribute("href", "/login");
    expect(headerSignUp).toHaveAttribute("href", "/login?mode=signup");
    expect(main).not.toContainElement(headerSignIn);
    expect(main).not.toContainElement(headerSignUp);

    const headerGitHub = banner.getByRole("link", { name: "Wallie on GitHub" });
    expect(headerGitHub).toHaveAttribute("href", "https://github.com/anantjain-xyz/wallie-dev");
    expect(headerGitHub.compareDocumentPosition(headerSignIn)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  it("keeps CTA links keyboard-focusable and names their destinations", () => {
    render(<LandingPage />);

    const banner = within(screen.getByRole("banner"));
    for (const [name, href] of [
      ["Sign in", "/login"],
      ["Sign up", "/login?mode=signup"],
    ]) {
      const link = banner.getByRole("link", { name });
      link.focus();
      expect(link).toHaveFocus();
      expect(link).toHaveAttribute("href", href);
    }

    const start = within(screen.getByRole("region", { name: "Make your own software factory" }));
    const hosted = start.getByRole("link", { name: "Sign up" });
    hosted.focus();
    expect(hosted).toHaveFocus();
    expect(hosted).toHaveAttribute("href", "/login?mode=signup");
    expect(hosted).toHaveAccessibleDescription(
      "Sign up with your email, then connect your GitHub repository, sandbox and coding agent.",
    );
    expect(start.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login");
    const selfHosted = start.getByRole("link", { name: "Read the self-hosting guide" });
    expect(selfHosted).toHaveAttribute(
      "href",
      "https://github.com/anantjain-xyz/wallie-dev/blob/main/docs/deployment/self-hosting.md",
    );
    expect(selfHosted).toHaveAccessibleDescription(
      "Deploy Wallie on your own Vercel and Supabase.",
    );
    expect(start.getByRole("heading", { level: 3, name: "Use wallie.dev" })).toBeVisible();
    expect(start.getByRole("heading", { level: 3, name: "Run it yourself" })).toBeVisible();

    const footer = within(screen.getByRole("contentinfo"));
    expect(footer.getByRole("link", { name: "Docs & source" })).toHaveAttribute(
      "href",
      "https://github.com/anantjain-xyz/wallie-dev#readme",
    );
    expect(footer.getByRole("link", { name: "MIT License" })).toHaveAttribute(
      "href",
      "https://github.com/anantjain-xyz/wallie-dev/blob/main/LICENSE",
    );
  });

  it("links to each chapter with focusable fragment targets", () => {
    render(<LandingPage />);

    for (const [name, target] of [
      ["Start the tour", "configure"],
      ["Configure", "configure"],
      ["Run", "run"],
      ["Improve", "improve"],
      ["Back to top", "top"],
    ]) {
      expect(screen.getByRole("link", { name })).toHaveAttribute("href", `#${target}`);
      expect(document.getElementById(target)).toHaveAttribute("tabindex", "-1");
    }
    expect(screen.queryByRole("link", { name: "See setup options" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Follow the evidence" })).toBeNull();
    expect(document.getElementById("start")).toHaveAttribute("tabindex", "-1");
    for (const [legacy, chapter] of [
      ["studio", "configure"],
      ["line", "run"],
    ]) {
      expect(document.getElementById(chapter)).toContainElement(document.getElementById(legacy));
      expect(document.getElementById(legacy)).toHaveAttribute("tabindex", "-1");
    }
  });
});
