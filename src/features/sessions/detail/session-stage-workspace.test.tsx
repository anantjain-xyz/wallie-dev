// @vitest-environment jsdom

import { useEffect } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionStageWorkspace, type SessionStageFocus } from "./session-stage-workspace";

import { SessionRunSurface, SessionRunHistory } from "./session-activity-presentation";

afterEach(cleanup);

describe("SessionStageWorkspace", () => {
  it("keeps counted history visible outside the run surface and uses one heading for artifacts", () => {
    const content = (focus: SessionStageFocus, count: number) => (
      <SessionStageWorkspace
        focus={focus}
        stageName="Build"
        stageSlug="build"
        artifact={<p>Output</p>}
        emptyText="Not started"
        reviewControls={null}
        activity={
          <>
            <SessionRunSurface>
              <p>Current run</p>
            </SessionRunSurface>
            <SessionRunHistory count={count} hasMore>
              <p>Older runs</p>
            </SessionRunHistory>
          </>
        }
      />
    );
    const view = render(content("run", 2));
    const older = screen.getByText("Older runs").closest("section")!;
    expect(older.closest(".ui-sheet")).toBeNull();
    expect(screen.getByText("Current run").closest(".ui-sheet")).not.toBeNull();
    expect(older.querySelector("h2")?.textContent).toBe("Run history2+");
    expect(older.closest("details")).toBeNull();
    view.rerender(content("artifact", 4));
    expect(older.querySelector("h2")).toBeNull();
    expect(screen.getByRole("heading", { name: "Run history" })).toBeTruthy();
    expect(older.closest("details")).toBeNull();
    expect(screen.getByText("Current run").closest(".ui-sheet")).toBeNull();
  });

  it("keeps live activity and review state mounted when the artifact arrives or a rerun starts", () => {
    const activityMount = vi.fn();
    const activityUnmount = vi.fn();
    const reviewMount = vi.fn();
    const decisionMount = vi.fn();
    const decisionUnmount = vi.fn();
    function Activity() {
      useEffect(() => {
        activityMount();
        return activityUnmount;
      }, []);
      return <p>Live activity</p>;
    }
    function Review() {
      useEffect(() => {
        reviewMount();
      }, []);
      return null;
    }
    function Decision() {
      useEffect(() => {
        decisionMount();
        return decisionUnmount;
      }, []);
      return <button type="button">Stage decision</button>;
    }
    const content = (focus: SessionStageFocus) => (
      <SessionStageWorkspace
        activity={<Activity />}
        artifact={<p>Artifact body</p>}
        decision={<Decision />}
        emptyText="Not started"
        focus={focus}
        reviewControls={<Review />}
        stageName="Build"
        stageSlug="build"
      />
    );
    const view = render(content("run"));
    const history = screen.getByRole("region", { name: "Session runs" });
    const decision = screen.getByRole("button", { name: "Stage decision" });
    expect(history.tagName).toBe("SECTION");
    expect(screen.queryByText("Artifact body")).toBeNull();
    view.rerender(content("artifact"));
    expect(screen.getByRole("heading", { name: "Run history" })).toBeTruthy();
    expect(screen.getByText("Artifact body")).toBeTruthy();
    expect(screen.getByText("Live activity")).toBeTruthy();
    view.rerender(content("run"));
    expect(screen.getByRole("region", { name: "Session runs" })).toBe(history);
    expect(activityMount).toHaveBeenCalledTimes(1);
    expect(activityUnmount).not.toHaveBeenCalled();
    expect(reviewMount).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Stage decision" })).toBe(decision);
    expect(decisionMount).toHaveBeenCalledTimes(1);
    expect(decisionUnmount).not.toHaveBeenCalled();
  });

  it("shows the table of contents only for the artifact view while keeping the decision mounted", () => {
    const content = (focus: SessionStageFocus) => (
      <SessionStageWorkspace
        activity={<p>Activity</p>}
        artifact={<p>Artifact body</p>}
        decision={<button type="button">Stage decision</button>}
        emptyText="Not started"
        focus={focus}
        reviewControls={null}
        stageName="Build"
        stageSlug="build"
        toc={<nav aria-label="Table of contents">Outline</nav>}
      />
    );
    const view = render(content("artifact"));
    expect(screen.getByRole("navigation", { name: "Table of contents" })).toBeTruthy();
    const decision = screen.getByRole("button", { name: "Stage decision" });
    view.rerender(content("run"));
    expect(screen.queryByRole("navigation", { name: "Table of contents" })).toBeNull();
    expect(screen.getByRole("button", { name: "Stage decision" })).toBe(decision);
  });

  it("mounts an earlier artifact only when requested, and resets disclosure for another stage", () => {
    const content = (stageSlug: string) => (
      <SessionStageWorkspace
        activity={<p>Activity</p>}
        artifact={<p>Earlier {stageSlug} output</p>}
        emptyText="Not started"
        focus="run"
        reviewControls={null}
        stageName={stageSlug}
        stageSlug={stageSlug}
      />
    );
    const view = render(content("build"));
    expect(screen.queryByText("Earlier build output")).toBeNull();
    const earlier = screen.getByText("Previous artifact").closest("details")!;
    earlier.open = true;
    fireEvent(earlier, new Event("toggle"));
    expect(screen.getByText("Earlier build output")).toBeTruthy();
    view.rerender(content("verify"));
    expect(screen.queryByText("Earlier build output")).toBeNull();
    expect(screen.queryByText("Earlier verify output")).toBeNull();
  });
});
