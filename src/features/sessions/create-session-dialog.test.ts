import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  getLinearUrlError,
  isCreateSessionSubmitDisabled,
  RepositoryField,
} from "./create-session-dialog";

describe("getLinearUrlError", () => {
  it("accepts empty and Linear URLs", () => {
    expect(getLinearUrlError("  ")).toBeNull();
    expect(getLinearUrlError("https://linear.app/acme/issue/TEAM-42/title")).toBeNull();
    expect(getLinearUrlError("https://custom.linear.app/acme/issue/TEAM-42/title")).toBeNull();
  });

  it("rejects non-Linear URLs", () => {
    expect(getLinearUrlError("https://example.com/acme/issue/TEAM-42")).toBe(
      "Paste a Linear issue link.",
    );
    expect(getLinearUrlError("https://linear.app/acme/settings")).toBe(
      "Paste a Linear issue link.",
    );
  });
});

describe("isCreateSessionSubmitDisabled", () => {
  it("waits for repository resolution, including the confirmed empty result", () => {
    expect(
      isCreateSessionSubmitDisabled({
        hasRepositoryResult: false,
        isRepositoryStale: false,
        isSubmitting: false,
        linearUrl: "",
        prompt: "Build the dashboard",
        selectedStageCount: 1,
        stageCount: 1,
      }),
    ).toBe(true);
    expect(
      isCreateSessionSubmitDisabled({
        hasRepositoryResult: true,
        isRepositoryStale: false,
        isSubmitting: false,
        linearUrl: "",
        prompt: "Build the dashboard",
        selectedStageCount: 1,
        stageCount: 1,
      }),
    ).toBe(false);
  });

  it("accepts either a prompt or a Linear issue URL", () => {
    expect(
      isCreateSessionSubmitDisabled({
        hasRepositoryResult: true,
        isRepositoryStale: false,
        isSubmitting: false,
        linearUrl: "",
        prompt: "",
        selectedStageCount: 1,
        stageCount: 1,
      }),
    ).toBe(true);
    expect(
      isCreateSessionSubmitDisabled({
        hasRepositoryResult: true,
        isRepositoryStale: false,
        isSubmitting: false,
        linearUrl: "https://linear.app/acme/issue/TEAM-42/title",
        prompt: "",
        selectedStageCount: 1,
        stageCount: 1,
      }),
    ).toBe(false);
  });

  it("blocks submission while the Linear issue URL is invalid", () => {
    expect(
      isCreateSessionSubmitDisabled({
        hasRepositoryResult: true,
        isRepositoryStale: false,
        isSubmitting: false,
        linearUrl: "https://linear.app/acme/settings",
        prompt: "Additional context",
        selectedStageCount: 1,
        stageCount: 1,
      }),
    ).toBe(true);
  });

  it("blocks submission while cached repository options are stale", () => {
    expect(
      isCreateSessionSubmitDisabled({
        hasRepositoryResult: true,
        isRepositoryStale: true,
        isSubmitting: false,
        linearUrl: "",
        prompt: "Build the dashboard",
        selectedStageCount: 1,
        stageCount: 1,
      }),
    ).toBe(true);
  });

  it("blocks submission when no pipeline stage is selected", () => {
    expect(
      isCreateSessionSubmitDisabled({
        hasRepositoryResult: true,
        isRepositoryStale: false,
        isSubmitting: false,
        linearUrl: "",
        prompt: "Build the dashboard",
        selectedStageCount: 0,
        stageCount: 3,
      }),
    ).toBe(true);
  });
});

describe("RepositoryField", () => {
  const cacheKey = { factoryId: "factory-1", userId: "user-1", workspaceId: "workspace-1" };
  const scopedOptions = { factoryId: cacheKey.factoryId, linearIssueLinking: true };
  const baseProps = {
    cacheKey,
    onValueChange: () => undefined,
    options: [],
    selectedGithubRepositoryId: "",
  };

  it("announces repository loading", () => {
    const html = renderToStaticMarkup(
      createElement(RepositoryField, {
        ...baseProps,
        snapshot: {
          data: null,
          error: null,
          isLoading: true,
          isRefreshing: false,
          isStale: false,
        },
      }),
    );

    expect(html).toContain('role="status"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("Loading session options…");
  });

  it("renders an accessible error with a retry button", () => {
    const html = renderToStaticMarkup(
      createElement(RepositoryField, {
        ...baseProps,
        snapshot: {
          data: null,
          error: "Repositories unavailable.",
          isLoading: false,
          isRefreshing: false,
          isStale: false,
        },
      }),
    );

    expect(html).toContain('role="alert"');
    expect(html).toContain("Repositories unavailable.");
    expect(html).toContain(">Retry session options</button>");
  });

  it("makes the confirmed empty state explicit", () => {
    const html = renderToStaticMarkup(
      createElement(RepositoryField, {
        ...baseProps,
        snapshot: {
          data: {
            ...scopedOptions,
            defaultGithubRepositoryId: null,
            pipelineId: null,
            repositoryOptions: [],
            stageOptions: [],
          },
          error: null,
          isLoading: false,
          isRefreshing: false,
          isStale: false,
        },
      }),
    );

    expect(html).toContain('role="status"');
    expect(html).toContain("This session will start without a repository.");
  });

  it("keeps stale options visible with an announced refresh state", () => {
    const html = renderToStaticMarkup(
      createElement(RepositoryField, {
        ...baseProps,
        options: [{ label: "acme/app", value: "repo-1" }],
        selectedGithubRepositoryId: "repo-1",
        snapshot: {
          data: {
            ...scopedOptions,
            defaultGithubRepositoryId: "repo-1",
            pipelineId: null,
            repositoryOptions: [{ fullName: "acme/app", id: "repo-1" }],
            stageOptions: [],
          },
          error: null,
          isLoading: false,
          isRefreshing: true,
          isStale: true,
        },
      }),
    );

    expect(html).toContain("acme/app");
    expect(html).toContain('role="status"');
    expect(html).toContain("Refreshing session options…");
  });

  it("announces a stale-cache error and offers keyboard-accessible refresh", () => {
    const html = renderToStaticMarkup(
      createElement(RepositoryField, {
        ...baseProps,
        options: [{ label: "acme/app", value: "repo-1" }],
        selectedGithubRepositoryId: "repo-1",
        snapshot: {
          data: {
            ...scopedOptions,
            defaultGithubRepositoryId: "repo-1",
            pipelineId: null,
            repositoryOptions: [{ fullName: "acme/app", id: "repo-1" }],
            stageOptions: [],
          },
          error: "Network unavailable.",
          isLoading: false,
          isRefreshing: false,
          isStale: true,
        },
      }),
    );

    expect(html).toContain('role="alert"');
    expect(html).toContain("Session options may be out of date. Network unavailable.");
    expect(html).toContain(">Refresh session options</button>");
  });

  it.each([
    { isStale: false, expected: "" },
    { isStale: true, expected: "Refreshing session options…" },
  ])(
    "leaves a fixed repository to its caller but keeps the stale notice ($isStale)",
    ({ isStale, expected }) => {
      const html = renderToStaticMarkup(
        createElement(RepositoryField, {
          ...baseProps,
          hideFixedRepository: true,
          options: [{ label: "acme/app", value: "repo-1" }],
          selectedGithubRepositoryId: "repo-1",
          snapshot: {
            data: {
              ...scopedOptions,
              defaultGithubRepositoryId: "repo-1",
              pipelineId: null,
              repositoryOptions: [{ fullName: "acme/app", id: "repo-1" }],
              stageOptions: [],
            },
            error: null,
            isLoading: false,
            isRefreshing: isStale,
            isStale,
          },
        }),
      );

      expect(html).not.toContain("acme/app");
      if (expected) expect(html).toContain(expected);
      else expect(html).toBe("");
    },
  );
});
