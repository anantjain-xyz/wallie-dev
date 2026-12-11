// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { DefaultPipelineHandoff } from "@/features/settings/default-pipeline-handoff";

afterEach(cleanup);

describe("DefaultPipelineHandoff", () => {
  it("renders Pipeline as an outline h2 with its handoff text as the tagline", () => {
    const { container } = render(
      <DefaultPipelineHandoff
        canManage
        editorHref="/w/acme/factory"
        factoryName="Product factory"
        pipeline={null}
        workspaceMembers={[]}
      />,
    );

    const heading = screen.getByRole("heading", { level: 2, name: "Pipeline" });
    expect(heading).toHaveClass("type-section-title");
    expect(container.querySelector("header p")).toHaveTextContent(
      "Edit, test and publish the pipeline for Product factory in Factory.",
    );
    expect(screen.getByRole("link", { name: "Open Default pipeline" })).toHaveAttribute(
      "href",
      "/w/acme/factory#definition-field-stages",
    );
  });

  it("shows the centered empty state when no pipeline is available to read", () => {
    render(
      <DefaultPipelineHandoff
        canManage={false}
        factoryName="Product factory"
        pipeline={null}
        workspaceMembers={[]}
      />,
    );

    const title = screen.getByText("No default pipeline");
    expect(title.parentElement).toHaveClass("text-center");
    expect(title.closest(".ui-sheet")).not.toBeNull();
  });
});
