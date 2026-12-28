// @vitest-environment jsdom

import { cleanup, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import axe from "axe-core";
import { afterEach, describe, expect, it } from "vitest";

import { PipelineReadView } from "@/features/pipeline/pipeline-read-view";

afterEach(cleanup);

const stage = {
  anyoneCanApprove: false,
  approverMemberIds: [] as string[],
  description: "Write the plan",
  pipelineId: "pipeline-1",
};

const pipeline = {
  id: "pipeline-1",
  isDefault: true,
  name: "Default",
  operatingRulesMd: "Keep changes small.",
  archivedStages: [
    {
      ...stage,
      archivedAt: "2026-09-01T12:00:00.000Z",
      id: "stage-old",
      name: "Legacy review",
      position: 3,
      promptTemplateMd: "",
      slug: "legacy-review",
    },
  ],
  stages: [
    {
      ...stage,
      approverMemberIds: ["member-1"],
      id: "stage-plan",
      name: "Plan",
      position: 1,
      promptTemplateMd: "Plan {{session.title}}",
      slug: "plan",
    },
    {
      ...stage,
      anyoneCanApprove: true,
      description: "Build",
      id: "stage-build",
      name: "Build",
      position: 2,
      promptTemplateMd: "",
      slug: "build",
    },
  ],
};

const members = [
  { avatarUrl: null, email: "ada@example.com", fullName: "Ada", id: "member-1", role: "owner" },
] as const;

describe("PipelineReadView", () => {
  it("lists stages as flat rows with approvers and a collapsed, bounded prompt", async () => {
    const { container } = render(<PipelineReadView members={members} pipeline={pipeline} />);

    // Setup has one default pipeline, so its name would only be noise.
    expect(screen.queryByText("Default")).not.toBeInTheDocument();

    const [plan, build] = within(container.querySelector("ol") as HTMLElement).getAllByRole(
      "listitem",
    );
    expect(plan).toHaveTextContent("1.Plan");
    expect(plan).toHaveTextContent("Write the plan");
    expect(plan).toHaveTextContent("Approvers: Ada");

    const prompt = plan?.querySelector("details");
    expect(prompt).not.toHaveAttribute("open");
    expect(prompt?.querySelector("summary")).toHaveTextContent("Prompt");
    const region = within(plan as HTMLElement).getByRole("region", {
      hidden: true,
      name: "Plan prompt",
    });
    expect(region).toHaveClass("max-h-80", "overflow-auto");
    expect(region).toHaveAttribute("tabindex", "0");

    // A description that only repeats the stage name is not shown twice.
    expect(build?.textContent).toBe("2.BuildApprovers: Any eligible workspace member");

    expect(screen.getByText("Operating rules").closest("details")).not.toHaveAttribute("open");
    expect(screen.getByText("Archived stages").closest("summary")).toHaveTextContent(
      "Archived stages, 1",
    );
    expect((await axe.run(container)).violations).toEqual([]);
  });

  it("says why owners and admins approve a stage that lists nobody", () => {
    const [plan, build] = pipeline.stages;
    render(
      <PipelineReadView
        members={members}
        pipeline={{
          ...pipeline,
          stages: [
            { ...plan!, approverMemberIds: [], approversLeft: true },
            { ...build!, anyoneCanApprove: false },
          ],
        }}
      />,
    );

    expect(screen.getByText("1.").closest("li")).toHaveTextContent(
      "Approvers: Workspace owners and admins, because everyone chosen for this stage left the workspace",
    );
    expect(screen.getByText("2.").closest("li")).toHaveTextContent(
      "Approvers: Workspace owners and admins, because no approver is chosen for this stage",
    );
  });

  it("explains a missing pipeline", () => {
    render(<PipelineReadView members={[]} pipeline={null} />);
    expect(screen.getByText("No default pipeline is available.")).toBeInTheDocument();
  });
});
