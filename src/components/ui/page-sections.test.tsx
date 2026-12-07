// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import {
  BlockedNote,
  ContentSection,
  EmptyState,
  ListGroup,
  ListRow,
  ListSheet,
  PAGE_WIDTH_WITH_NAV,
  PinnedStatus,
  SectionNavLayout,
  SectionPanel,
} from "@/components/ui/page-sections";
import { Status } from "@/components/ui/status";

afterEach(cleanup);

describe("ContentSection", () => {
  it("labels the section by its heading and keeps the number out of the name", () => {
    render(
      <ContentSection
        description="Notes wait here until you approve them."
        headingId="review-h"
        id="review"
        number={2}
        title="Awaiting review"
      >
        <p>Body</p>
      </ContentSection>,
    );
    const section = screen.getByRole("region", { name: "Awaiting review" });
    expect(section).toHaveAttribute("id", "review");
    const heading = screen.getByRole("heading", { level: 2, name: "Awaiting review" });
    expect(heading).toHaveAttribute("id", "review-h");
    expect(heading).toHaveAttribute("tabindex", "-1");
    expect(within(heading).getByText("2")).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByText("Notes wait here until you approve them.")).toHaveClass("max-w-[65ch]");
  });

  it("shows a count badge beside the title, neutral unless it needs attention", () => {
    const { rerender } = render(
      <ContentSection count={0} headingId="h" id="s" title="Library">
        <p>Body</p>
      </ContentSection>,
    );
    expect(screen.getByRole("heading", { name: "Library 0" })).toBeInTheDocument();
    expect(screen.getByText("0")).toHaveClass("bg-control-muted", "text-muted");

    rerender(
      <ContentSection count={3} countTone="attention" headingId="h" id="s" title="Awaiting review">
        <p>Body</p>
      </ContentSection>,
    );
    expect(screen.getByText("3")).toHaveClass("bg-accent-soft", "text-accent");
  });

  it("renders no number or count when none is given", () => {
    render(
      <ContentSection
        actions={<button type="button">Browse runs</button>}
        headingId="h"
        id="s"
        title="Library"
      >
        <p>Body</p>
      </ContentSection>,
    );
    expect(screen.getByRole("heading", { name: "Library" }).children).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Browse runs" })).toBeInTheDocument();
  });
});

describe("SectionPanel", () => {
  it("titles the panel and marks it read-only on request", () => {
    render(
      <SectionPanel
        anchorId="routing-preview"
        readOnly
        tagline="What the fields resolve to."
        title="Preview"
      >
        <p>Body</p>
      </SectionPanel>,
    );
    expect(screen.getByRole("heading", { level: 3, name: "Preview" })).toBeInTheDocument();
    expect(screen.getByText("Read-only")).toBeInTheDocument();
    expect(document.getElementById("routing-preview")).not.toBeNull();
  });
});

describe("SectionNavLayout", () => {
  it("puts the list beside the content in the definition editor's grid", () => {
    const { container } = render(
      <SectionNavLayout nav={<nav aria-label="On this page" />}>
        <p>Content</p>
      </SectionNavLayout>,
    );
    expect(container.firstChild).toHaveClass("lg:grid-cols-[200px_minmax(0,1fr)]");
    expect(screen.getByRole("navigation", { name: "On this page" })).toBeInTheDocument();
    expect(PAGE_WIDTH_WITH_NAV).toBe("max-w-[1240px]");
  });
});

describe("ListSheet and ListRow", () => {
  it("links the name when there is an href and leaves it plain otherwise", () => {
    render(
      <ListSheet
        footer={<span>Page 1 of 2</span>}
        header={<form role="search" aria-label="Search scorers" />}
        label="Factory scorers"
      >
        <ListRow
          details={["correctness · Boolean"]}
          href="/w/acme/scorers/correctness"
          name="Correctness"
          status={<Status label="In release #4" value="approved" />}
          trailing={<a href="#pin">Pin revision 3</a>}
        />
        <ListRow name="Scope" trailing="Updated Nov 24" />
      </ListSheet>,
    );
    const sheet = screen.getByRole("region", { name: "Factory scorers" });
    expect(sheet).toHaveClass("ui-sheet", "divide-y", "divide-border");
    expect(within(sheet).getByRole("search", { name: "Search scorers" })).toBeInTheDocument();
    expect(within(sheet).getByText("Page 1 of 2")).toBeInTheDocument();

    const [first, second] = within(sheet).getAllByRole("listitem");
    const link = within(first).getByRole("link", { name: "Correctness" });
    expect(link).toHaveAttribute("href", "/w/acme/scorers/correctness");
    expect(link).toHaveAttribute(
      "class",
      "font-semibold text-foreground wrap-anywhere hover:text-accent",
    );
    expect(link.className).not.toMatch(/\bunderline\b/);
    expect(within(first).getByText("In release #4")).toBeInTheDocument();
    expect(within(first).getByText("correctness · Boolean")).toHaveClass("text-muted");
    expect(within(first).getByRole("link", { name: "Pin revision 3" })).toBeInTheDocument();

    expect(within(second).queryByRole("link")).toBeNull();
    expect(within(second).getByText("Scope")).toHaveClass("font-semibold");
    expect(within(second).getByText("Updated Nov 24")).toHaveClass("text-muted", "shrink-0");
  });

  it("renders a plain sheet without a label, and groups rows under a label", () => {
    const { container } = render(
      <ListSheet>
        <ListGroup label="Read by new sessions · 4 of 8">
          <ListRow name="Worker must run alongside the dev server" />
        </ListGroup>
        <ListGroup label="Not read · 3">
          <ListRow name="Use pnpm" />
        </ListGroup>
      </ListSheet>,
    );
    expect(screen.queryByRole("region", { name: "" })).toBeNull();
    expect(container.firstChild?.nodeName).toBe("DIV");
    const group = screen.getByRole("region", { name: "Read by new sessions · 4 of 8" });
    expect(
      within(group).getByRole("heading", { level: 3, name: "Read by new sessions · 4 of 8" }),
    ).toBeInTheDocument();
    expect(within(group).getByText("Worker must run alongside the dev server")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Not read · 3" })).toBeInTheDocument();
  });
});

describe("EmptyState", () => {
  it("is its own sheet with a title, one sentence, the action and extra rows", () => {
    const { container } = render(
      <EmptyState
        action={<a href="/new">New scorer</a>}
        description="A scorer grades a sample of finished runs."
        id="scorers-empty"
        illustration="blueprint"
        title="No scorers in this factory yet"
      >
        <ul aria-label="Presets">
          <li>Correctness</li>
        </ul>
      </EmptyState>,
    );
    const sheet = container.firstChild as HTMLElement;
    expect(sheet).toHaveClass("ui-sheet", "divide-y");
    expect(sheet).toHaveAttribute("id", "scorers-empty");
    expect(screen.getByText("No scorers in this factory yet")).toHaveClass("font-semibold");
    expect(screen.getByText("A scorer grades a sample of finished runs.")).toHaveClass(
      "max-w-[46ch]",
    );
    expect(screen.getByRole("link", { name: "New scorer" })).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Presets" })).toBeInTheDocument();
    expect(container.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  });

  it("centers the copy and action in a single hero block", () => {
    const { container } = render(
      <EmptyState
        action={<button type="button">Do it</button>}
        description="Support copy."
        title="Nothing here"
      />,
    );
    const hero = container.querySelector(".flex.flex-col.items-center.text-center");
    expect(hero).not.toBeNull();
    expect(hero).toHaveClass("py-10", "sm:py-12");
    expect(screen.getByRole("button", { name: "Do it" }).parentElement).toHaveClass(
      "justify-center",
    );
  });

  it("embeds inside an existing surface without its own sheet chrome", () => {
    const { container } = render(<EmptyState surface="embedded" title="Empty inside a card" />);
    const wrapper = container.firstChild as HTMLElement;
    expect(wrapper).not.toHaveClass("ui-sheet");
    expect(wrapper).toHaveClass("divide-y");
  });

  it("supports compact density and a semantic heading level", () => {
    const { container } = render(
      <EmptyState density="compact" headingAs="h3" title="Compact empty" />,
    );
    expect(screen.getByRole("heading", { level: 3, name: "Compact empty" })).toBeInTheDocument();
    const hero = container.querySelector(".flex.flex-col.items-center.text-center");
    expect(hero).toHaveClass("py-7");
  });

  it("announces the title as a status when asked", () => {
    render(<EmptyState status title="No pending items" />);
    expect(screen.getByRole("status")).toHaveTextContent("No pending items");
  });
});

describe("ListSheet empty", () => {
  it("renders the empty slot in place of the row list, inside a valid sheet", () => {
    render(
      <ListSheet
        empty={<EmptyState surface="embedded" title="No scorers match this search" />}
        label="Factory scorers"
      >
        <ListRow name="Should not render" />
      </ListSheet>,
    );
    const sheet = screen.getByRole("region", { name: "Factory scorers" });
    expect(within(sheet).getByText("No scorers match this search")).toBeInTheDocument();
    expect(screen.queryByRole("listitem")).toBeNull();
    expect(sheet.querySelector("ul")).toBeNull();
  });
});

describe("BlockedNote", () => {
  it("says what is needed and links to where it is provided", () => {
    render(
      <BlockedNote href="#execution-grants" linkLabel="Go to Execution grants">
        Needs an approved grant that allows at least one machine command.
      </BlockedNote>,
    );
    const link = screen.getByRole("link", { name: "Go to Execution grants" });
    expect(link).toHaveAttribute("href", "#execution-grants");
    expect(link.closest("p")).toHaveTextContent(
      "Needs an approved grant that allows at least one machine command. Go to Execution grants",
    );
  });
});

describe("PinnedStatus", () => {
  it("lists label and value pairs, the actions and a second row", () => {
    const { container } = render(
      <PinnedStatus
        actions={<button type="button">Save draft</button>}
        actionsLabel="Draft actions"
        id="edit-controls"
        items={[
          { label: "In release", value: <a href="#r2">Revision 2</a> },
          { label: "Latest saved", value: "Revision 3" },
          { label: "Working copy", tone: "muted", value: "No unsaved edits" },
          { label: "Draft", tone: "warning", value: "Unsaved edits" },
        ]}
      >
        <p role="status">Revision 3 saved.</p>
      </PinnedStatus>,
    );
    const sheet = container.firstChild as HTMLElement;
    expect(sheet).toHaveClass("ui-sheet");
    expect(sheet).toHaveAttribute("id", "edit-controls");
    const terms = screen.getAllByRole("term").map((term) => term.textContent);
    expect(terms).toEqual(["In release", "Latest saved", "Working copy", "Draft"]);
    const values = screen.getAllByRole("definition");
    expect(within(values[0]).getByRole("link", { name: "Revision 2" })).toBeInTheDocument();
    expect(values[1]).toHaveClass("font-medium");
    expect(values[2]).toHaveClass("text-muted");
    expect(values[3]).toHaveClass("text-warning");
    expect(screen.getByRole("group", { name: "Draft actions" })).toContainElement(
      screen.getByRole("button", { name: "Save draft" }),
    );
    expect(screen.getByRole("status").parentElement).toHaveClass("border-t", "border-border");
  });

  it("leaves out the actions group and the second row when not given", () => {
    render(<PinnedStatus items={[{ label: "Published", value: "Not published" }]} />);
    expect(screen.queryByRole("group")).toBeNull();
    expect(document.querySelector(".border-t")).toBeNull();
  });
});
