import { describe, expect, it } from "vitest";

import {
  buildWallieBlockingReasons,
  canRetryWallieRun,
  getWallieSessionRunBlock,
  inferWallieRunMode,
} from "@/features/wallie/utils";
import type { WallieVercelSandboxConnectionStatus } from "@/features/wallie/types";

const connectedVercel: WallieVercelSandboxConnectionStatus = {
  connected: true,
  lastValidationError: null,
  status: "connected",
};

describe("inferWallieRunMode", () => {
  it("returns code when a repository is linked", () => {
    expect(inferWallieRunMode("repo-id-123")).toBe("code");
  });

  it("returns project when no repository is linked", () => {
    expect(inferWallieRunMode(null)).toBe("project");
  });
});

describe("canRetryWallieRun", () => {
  it("allows retry for failed or canceled runs when no active run exists", () => {
    expect(canRetryWallieRun("error", false)).toBe(true);
    expect(canRetryWallieRun("canceled", false)).toBe(true);
    expect(canRetryWallieRun("success", false)).toBe(false);
  });

  it("blocks retry when an active run exists", () => {
    expect(canRetryWallieRun("error", true)).toBe(false);
  });
});

describe("getWallieSessionRunBlock", () => {
  it.each(["in_progress", "awaiting_review", "rejected"] as const)(
    "allows an unarchived %s session to request work",
    (phaseStatus) => {
      expect(getWallieSessionRunBlock({ archivedAt: null, phaseStatus })).toBeNull();
    },
  );

  // Final approval also sets the archive time of a session without a Linear issue.
  it.each([null, "2026-11-08T12:00:00.000Z"])(
    "blocks completed work as complete with archive time %s",
    (archivedAt) => {
      expect(getWallieSessionRunBlock({ archivedAt, phaseStatus: "approved" })).toEqual({
        code: "session_not_runnable",
        message: "This session is complete. There is nothing left to run.",
      });
    },
  );

  it.each(["in_progress", "awaiting_review", "rejected"] as const)(
    "blocks archived %s sessions as archived",
    (phaseStatus) => {
      expect(
        getWallieSessionRunBlock({ archivedAt: "2026-11-08T12:00:00.000Z", phaseStatus }),
      ).toEqual({
        code: "session_archived",
        message: "This session is archived.",
      });
    },
  );
});

describe("buildWallieBlockingReasons", () => {
  it("blocks code mode without a repository", () => {
    const reasons = buildWallieBlockingReasons({
      hasActiveRun: false,
      mode: "code",
      repository: null,
      vercelSandboxConnection: connectedVercel,
    });
    expect(reasons).toHaveLength(1);
    expect(reasons[0]!.code).toBe("repository_unavailable");
  });

  it.each(["code", "project"] as const)(
    "blocks a retry without a repository in %s mode",
    (mode) => {
      const reasons = buildWallieBlockingReasons({
        hasActiveRun: false,
        mode,
        repository: null,
        requiresRepository: true,
        vercelSandboxConnection: connectedVercel,
      });
      expect(reasons.map(({ code }) => code)).toEqual(["repository_unavailable"]);
    },
  );

  it("no reasons when project mode is configured", () => {
    const reasons = buildWallieBlockingReasons({
      hasActiveRun: false,
      mode: "project",
      repository: null,
      vercelSandboxConnection: connectedVercel,
    });
    expect(reasons).toHaveLength(0);
  });

  it("identifies the selected provider when its sandbox connection is missing", () => {
    const reasons = buildWallieBlockingReasons({
      hasActiveRun: false,
      mode: "project",
      repository: null,
      vercelSandboxConnection: {
        connected: false,
        lastValidationError: null,
        provider: "e2b",
        providerLabel: "E2B",
        status: "missing",
      },
    });

    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toMatchObject({
      code: "sandbox_connection_missing",
      message: "Connect a sandbox provider in workspace settings before starting Wallie runs.",
      provider: "e2b",
    });
  });

  it("does not block missing Vercel Sandbox when the selected sandbox does not require Vercel", () => {
    const reasons = buildWallieBlockingReasons({
      hasActiveRun: false,
      mode: "project",
      repository: null,
      requiresVercelSandbox: false,
      vercelSandboxConnection: {
        connected: false,
        lastValidationError: null,
        status: "missing",
      },
    });

    expect(reasons).toHaveLength(0);
  });

  it("blocks when Vercel Sandbox is invalid", () => {
    const reasons = buildWallieBlockingReasons({
      hasActiveRun: false,
      mode: "project",
      repository: null,
      vercelSandboxConnection: {
        connected: false,
        lastValidationError: "Vercel rejected the token.",
        status: "error",
      },
    });

    expect(reasons).toHaveLength(1);
    expect(reasons[0]!.code).toBe("sandbox_connection_invalid");
  });
});
