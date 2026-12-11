// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { WorkspaceScopeForward } from "@/components/app-shell/workspace-scope-context";

const router = vi.hoisted(() => ({ replace: vi.fn() }));
const { replace } = router;

vi.mock("next/navigation", () => ({
  useRouter: () => router,
}));

describe("WorkspaceScopeForward", () => {
  it("keeps the loading UI on screen while it replaces the hint URL once", () => {
    const view = render(
      <WorkspaceScopeForward href="/w/tandem/factory?factory=mobile">
        <p role="status">Loading factory overview</p>
      </WorkspaceScopeForward>,
    );
    expect(screen.getByRole("status")).toHaveTextContent("Loading factory overview");
    expect(replace).toHaveBeenCalledExactlyOnceWith("/w/tandem/factory?factory=mobile");

    view.rerender(
      <WorkspaceScopeForward href="/w/tandem/factory?factory=mobile">
        <p role="status">Loading factory overview</p>
      </WorkspaceScopeForward>,
    );
    expect(replace).toHaveBeenCalledOnce();
  });
});
