// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it } from "vitest";

import { MetadataItem, MetadataList, PageContainer, PageHeader } from "@/components/ui/page-shell";

afterEach(cleanup);

function classesOf(element: Element | null) {
  return element?.getAttribute("class")?.split(/\s+/) ?? [];
}

describe("MetadataList", () => {
  it.each([undefined, "table", "compact"] as const)(
    "preserves dl semantics and overrides in %s",
    (variant) => {
      render(
        <MetadataList aria-label="Execution" className="test-spacing" variant={variant}>
          <MetadataItem label="Agent" value="Wallie" />
          <MetadataItem
            label="Revision"
            copyLabel="Commit SHA"
            copyValue="abc0123456789"
            value="abc0123"
          />
        </MetadataList>,
      );
      const term = screen.getByText("Revision");
      const button = screen.getByRole("button", { name: "Copy commit SHA: abc0123" });
      expect(term.tagName).toBe("DT");
      expect(button.closest("dd")).toBe(term.nextElementSibling);
      const list = term.closest("dl");
      expect(list).toHaveClass("ui-metadata-list", "test-spacing");
      expect(list?.classList.contains("ui-metadata-list-compact")).toBe(variant === "compact");
      expect(list).toHaveAttribute("aria-label", "Execution");
    },
  );
});

describe("PageContainer", () => {
  it("uses tighter top padding on phones and keeps the desktop padding", () => {
    render(<PageContainer>content</PageContainer>);
    const classes = classesOf(screen.getByText("content"));
    expect(classes).toEqual(expect.arrayContaining(["pt-4", "sm:pt-10"]));
    expect(classes).not.toContain("pt-8");
  });

  it("lets a page override the top padding", () => {
    render(<PageContainer className="pt-5 sm:pt-10">content</PageContainer>);
    const classes = classesOf(screen.getByText("content"));
    expect(classes).toContain("pt-5");
    expect(classes).not.toContain("pt-4");
  });
});

describe("PageHeader", () => {
  it("keeps the title, then the actions, then a full-row description on phones", () => {
    render(
      <PageHeader
        actions={<a href="/new">New agent</a>}
        actionsRightOnDesktop
        description="Reusable system prompts."
        title="Agents"
      />,
    );
    const header = screen.getByRole("banner");
    const heading = screen.getByRole("heading", { level: 1, name: "Agents" });
    const description = screen.getByText("Reusable system prompts.");
    const actions = screen.getByRole("link", { name: "New agent" }).parentElement;

    expect(classesOf(header)).toEqual(
      expect.arrayContaining([
        "flex",
        "flex-wrap",
        "max-sm:items-center",
        "mb-4",
        "sm:mb-10",
        "sm:grid",
        "sm:grid-cols-[minmax(0,1fr)_auto]",
      ]),
    );
    expect(classesOf(header)).not.toContain("grid");
    // The title column dissolves into the header row on phones only.
    expect(classesOf(heading.parentElement)).toEqual(
      expect.arrayContaining(["max-sm:contents", "sm:space-y-2"]),
    );
    expect(classesOf(heading)).toEqual(
      expect.arrayContaining(["type-page-title", "max-sm:flex-[1_1_8rem]", "max-sm:min-w-0"]),
    );
    expect(classesOf(description)).toEqual(
      expect.arrayContaining([
        "type-body",
        "max-sm:order-last",
        "max-sm:basis-full",
        "max-sm:text-[0.8125rem]",
        "max-sm:leading-5",
      ]),
    );
    expect(classesOf(actions)).toEqual(
      expect.arrayContaining(["max-sm:max-w-full", "sm:justify-self-end"]),
    );
  });

  it("keeps the wrapping flex layout and full-row eyebrow without the desktop column", () => {
    render(<PageHeader eyebrow="Factory" title="Runs" />);
    const header = screen.getByRole("banner");
    expect(classesOf(header)).toEqual(
      expect.arrayContaining(["flex", "flex-wrap", "justify-between"]),
    );
    expect(classesOf(header)).not.toContain("sm:grid");
    expect(classesOf(screen.getByText("Factory"))).toContain("max-sm:basis-full");
  });

  it("wraps a caller-rendered title in a phone title-row item", () => {
    render(<PageHeader title={<h1>Sessions</h1>} titleAsChild />);
    const heading = screen.getByRole("heading", { level: 1, name: "Sessions" });
    expect(classesOf(heading)).toEqual([]);
    expect(classesOf(heading.parentElement)).toEqual(
      expect.arrayContaining(["max-sm:flex-[1_1_8rem]", "max-sm:min-w-0"]),
    );
  });

  it("renders no actions wrapper without actions and keeps page overrides", () => {
    render(<PageHeader className="mb-6 items-center" title="Inbox" />);
    const header = screen.getByRole("banner");
    expect(header.children).toHaveLength(1);
    expect(classesOf(header)).toEqual(expect.arrayContaining(["mb-6", "items-center"]));
    expect(classesOf(header)).not.toContain("mb-4");
  });
});
