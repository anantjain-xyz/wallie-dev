import { afterEach, describe, expect, it, vi } from "vitest";

import {
  registerWorkspaceNavigationGuard,
  runWorkspaceGuardedNavigation,
} from "@/components/app-shell/workspace-navigation-guard";

describe("workspace navigation guard", () => {
  let unregister: (() => void) | null = null;

  afterEach(() => {
    unregister?.();
    unregister = null;
  });

  it("navigates immediately when no guard is registered", () => {
    const navigate = vi.fn();
    runWorkspaceGuardedNavigation(navigate, null);
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it("defers navigation to the registered guard and can unregister", () => {
    const navigate = vi.fn();
    const guard = vi.fn();
    unregister = registerWorkspaceNavigationGuard(guard);

    runWorkspaceGuardedNavigation(navigate, null);
    expect(guard).toHaveBeenCalledWith(navigate, null);
    expect(navigate).not.toHaveBeenCalled();

    unregister();
    unregister = null;
    runWorkspaceGuardedNavigation(navigate, null);
    expect(navigate).toHaveBeenCalledTimes(1);
  });
});
