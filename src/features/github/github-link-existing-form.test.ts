import React, { type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({ load: vi.fn(), loadChoices: vi.fn() }));
vi.mock("@/features/github/linkable-installations", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/github/linkable-installations")>()),
  loadLinkableGitHubInstallations: mocked.load,
  loadPendingGitHubInstallationChoices: mocked.loadChoices,
}));

import {
  GitHubLinkExisting,
  GitHubLinkExistingForm,
} from "@/features/github/github-link-existing-form";
import type { LinkableGitHubInstallation } from "@/features/github/linkable-installations";

const WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";
const installations: LinkableGitHubInstallation[] = [
  {
    installationId: 123,
    targetName: "acme",
    targetType: "Organization",
    workspaceNames: ["Acme Production", "Acme Staging"],
  },
  { installationId: 456, targetName: "riley-park", targetType: "User", workspaceNames: [] },
];

async function render(props: Partial<Parameters<typeof GitHubLinkExistingForm>[0]> = {}) {
  const element = await GitHubLinkExistingForm({
    installations,
    source: "settings",
    workspaceId: WORKSPACE_ID,
    ...props,
  });
  return element ? renderToStaticMarkup(element) : "";
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("GitHubLinkExistingForm", () => {
  it("offers a closed secondary disclosure that explains what linking grants", async () => {
    const markup = await render();

    expect(markup).toMatch(/^<details class="ui-disclosure"><summary[^>]*>/);
    expect(markup).toContain("Already installed on GitHub? Link it");
    expect(markup).toContain(
      "GitHub first confirms that you own the account or administer the organization.",
    );
    expect(markup).toContain(
      "This workspace then sees every repository the installation can access.",
    );
    expect(markup).not.toContain("<script");
  });

  it("lists each installation as its own same-origin form posting to the link route", async () => {
    const markup = await render({ source: "onboarding" });
    const forms = (markup.match(/<form[^>]*>.*?<\/form>/g) ?? []).slice(0, -1);

    expect(forms).toHaveLength(2);
    for (const [index, form] of forms.entries()) {
      const installation = installations[index]!;
      expect(form).toMatch(/^<form [^>]*action="\/api\/github\/link" method="post">/);
      expect(form).toContain(`<input type="hidden" name="workspaceId" value="${WORKSPACE_ID}"/>`);
      expect(form).toContain(
        `<input type="hidden" name="installationId" value="${installation.installationId}"/>`,
      );
      expect(form).toContain('<input type="hidden" name="source" value="onboarding"/>');
      expect(form).toContain(`aria-label="Link ${installation.targetName}"`);
      expect(form).toContain('type="submit">Link</button>');
    }
    expect(forms[0]).toContain("GitHub organization · Used in Acme Production, Acme Staging");
    expect(forms[1]).toContain("GitHub user</p>");
  });

  it("opens and says so when the installations GitHub listed can't be read", async () => {
    const markup = await render({ choices: Promise.resolve(null) });

    expect(markup).toContain('<details class="ui-disclosure" open');
    expect(markup).toContain('role="alert"');
  });

  it("escapes installation and workspace names", async () => {
    const markup = await render({
      installations: [
        {
          installationId: 7,
          targetName: "<img src=x>",
          targetType: "User",
          workspaceNames: ['"><script>'],
        },
      ],
    });

    expect(markup).not.toContain("<img src=x>");
    expect(markup).not.toContain("<script>");
    expect(markup).toContain("&lt;img src=x&gt;");
  });

  it("ends with Find on GitHub, a same-origin form that asks GitHub instead of naming an installation", async () => {
    const markup = await render({ source: "onboarding" });
    const finder = (markup.match(/<form[^>]*>.*?<\/form>/g) ?? []).at(-1) ?? "";

    expect(finder).toMatch(/^<form [^>]*action="\/api\/github\/link" method="post">/);
    expect(finder).toContain(`<input type="hidden" name="workspaceId" value="${WORKSPACE_ID}"/>`);
    expect(finder).toContain('<input type="hidden" name="intent" value="pick"/>');
    expect(finder).toContain('<input type="hidden" name="source" value="onboarding"/>');
    expect(finder).not.toContain('name="installationId"');
    expect(finder).toContain("Not listed? GitHub can list the installations of this app");
    expect(finder).toContain('type="submit">Find on GitHub</button>');
  });

  it("offers only Find on GitHub, closed, when there is nothing to list yet", async () => {
    for (const empty of [[], Promise.resolve([])]) {
      const element = await GitHubLinkExistingForm({
        installations: empty,
        source: "settings",
        workspaceId: WORKSPACE_ID,
      });
      const markup = renderToStaticMarkup(element);
      expect(markup).toMatch(/^<details class="ui-disclosure"><summary/);
      expect(markup).not.toContain("<ul");
      expect(markup).not.toContain("Not listed?");
      expect(markup).toContain("GitHub can list the installations of this app");
      expect(markup.match(/<form/g)).toHaveLength(1);
    }
  });

  it("opens with GitHub's choices merged into the list, once each", async () => {
    const markup = await render({
      choices: [
        { installationId: 123, targetName: "acme", targetType: "Organization", workspaceNames: [] },
        {
          installationId: 789,
          targetName: "beta-org",
          targetType: "Organization",
          workspaceNames: [],
        },
      ],
    });

    expect(markup).toMatch(/^<details class="ui-disclosure" open="">/);
    const ids = [...markup.matchAll(/name="installationId" value="(\d+)"/g)].map(
      (match) => match[1],
    );
    expect(ids).toEqual(["123", "789", "456"]);
    expect(markup).toContain("GitHub organization · Used in Acme Production, Acme Staging");
  });
});

describe("GitHubLinkExisting", () => {
  const github = { installation: null, missingAppKeys: [] };

  it.each([
    { canManage: false, github },
    {
      canManage: true,
      github: { ...github, installation: { installationId: 1 } as never },
    },
    { canManage: true, github: { ...github, missingAppKeys: ["GITHUB_APP_ID"] } },
  ])("offers nothing to non-managers, linked workspaces, or unconfigured apps", (props) => {
    expect(
      GitHubLinkExisting({ ...props, source: "settings", workspaceId: WORKSPACE_ID }),
    ).toBeNull();
    expect(mocked.load).not.toHaveBeenCalled();
    expect(mocked.loadChoices).not.toHaveBeenCalled();
  });

  it("streams the manager's installations and still offers Find on GitHub if they cannot load", async () => {
    mocked.load.mockRejectedValue(new Error("unavailable"));
    mocked.loadChoices.mockRejectedValue(new Error("unavailable"));

    const slot = GitHubLinkExisting({
      canManage: true,
      github,
      source: "onboarding",
      workspaceId: WORKSPACE_ID,
    }) as ReactElement<{ children: ReactElement<Parameters<typeof GitHubLinkExistingForm>[0]> }>;

    expect(slot.type).toBe(React.Suspense);
    expect(mocked.load).toHaveBeenCalledExactlyOnceWith(WORKSPACE_ID);
    expect(mocked.loadChoices).toHaveBeenCalledExactlyOnceWith(WORKSPACE_ID);
    const form = slot.props.children;
    expect(form.type).toBe(GitHubLinkExistingForm);
    expect(form.props).toMatchObject({ source: "onboarding", workspaceId: WORKSPACE_ID });
    const markup = renderToStaticMarkup(await GitHubLinkExistingForm(form.props));
    expect(markup).not.toContain('name="installationId"');
    expect(markup).toContain("Find on GitHub");
  });
});
