// @vitest-environment jsdom

import { render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Button, ButtonAnchor, ButtonLink } from "@/components/ui/button";

describe("glass buttons", () => {
  it("adds nothing to server markup, so documents keep their byte budgets", () => {
    expect(
      renderToStaticMarkup(
        <Button className="ui-button" type="button">
          Save
        </Button>,
      ),
    ).toBe('<button class="ui-button" type="button">Save</button>');
    expect(
      renderToStaticMarkup(
        <ButtonAnchor className="ui-button" href="https://example.com">
          Open
        </ButtonAnchor>,
      ),
    ).toBe('<a class="ui-button" href="https://example.com">Open</a>');
  });

  it("stays a plain, fully usable control without WebGL2", () => {
    render(
      <>
        <Button className="ui-button-primary" type="button">
          Approve
        </Button>
        <ButtonLink className="ui-button" href="/docs">
          Docs
        </ButtonLink>
      </>,
    );
    const button = screen.getByRole("button", { name: "Approve" });
    expect(button.hasAttribute("data-glass-host")).toBe(false);
    expect(button.querySelector("canvas")).toBeNull();
    expect(screen.getByRole("link", { name: "Docs" }).getAttribute("href")).toBe("/docs");
  });
});
