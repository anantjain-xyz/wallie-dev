// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

import { openSettingsDisclosure } from "@/features/settings/settings-disclosure";
import { Section } from "@/features/settings/settings-ui";

afterEach(cleanup);

function details(id: string) {
  return document.querySelector<HTMLDetailsElement>(`#${id} > details`)!;
}

describe("Section disclosure", () => {
  it("renders a plain section without a disclosure", () => {
    const markup = renderToStaticMarkup(
      <Section anchorId="usage" title="Usage">
        <p>Body</p>
      </Section>,
    );
    expect(markup).not.toContain("<details");
    expect(markup).toContain('<section class="min-w-0 scroll-mt-4" id="usage"><header');
  });

  it("renders a summary row with the current value and attention, closed by default", () => {
    render(
      <Section
        anchorId="github"
        disclosure={{ attention: "Suspended", summary: "acme-corp · Suspended" }}
        heading="h3"
        tagline="Connect the org."
        title="GitHub"
      >
        <p>Form</p>
      </Section>,
    );
    const disclosure = details("github");
    expect(disclosure).toHaveAttribute("data-settings-disclosure");
    expect(disclosure).not.toHaveAttribute("open");
    expect(disclosure).not.toHaveAttribute("name");
    const summary = disclosure.querySelector("summary")!;
    expect(summary).toHaveClass("settings-disclosure-summary");
    expect(summary).toHaveTextContent("GitHub");
    expect(summary).toHaveTextContent("acme-corp · Suspended");
    expect(screen.getByLabelText("Suspended")).toHaveAttribute("data-status", "needs_attention");
    // The section heading stays for desktop and for focus after a jump.
    expect(screen.getByRole("heading", { hidden: true, name: "GitHub" })).toHaveClass(
      "settings-disclosure-heading",
    );
    expect(disclosure).toContainElement(screen.getByText("Form"));
  });

  it("server-renders open sections open", () => {
    const markup = renderToStaticMarkup(
      <Section anchorId="runtime" disclosure={{ open: true }} title="Agent runtime">
        <p>Form</p>
      </Section>,
    );
    expect(markup).toMatch(/<details[^>]* open=""/);
  });

  it("opens when it gains errors or edits and stays open after they clear", () => {
    const view = (open: boolean) => (
      <Section anchorId="runtime" disclosure={{ open }} title="Agent runtime">
        <p>Form</p>
      </Section>
    );
    const { rerender } = render(view(false));
    expect(details("runtime").open).toBe(false);
    rerender(view(true));
    expect(details("runtime").open).toBe(true);
    rerender(view(false));
    expect(details("runtime").open).toBe(true);
  });
});

describe("openSettingsDisclosure", () => {
  it("opens the target's own disclosure and any disclosure around it", () => {
    render(
      <>
        <Section anchorId="outer" disclosure={{}} title="Outer">
          <div id="inner-target">Inner</div>
        </Section>
        <Section anchorId="verify" disclosure={{}} title="Verify setup">
          <p>Checks</p>
        </Section>
      </>,
    );
    openSettingsDisclosure(document.getElementById("verify")!);
    expect(details("verify").open).toBe(true);
    expect(details("outer").open).toBe(false);
    openSettingsDisclosure(document.getElementById("inner-target")!);
    expect(details("outer").open).toBe(true);
  });
});
