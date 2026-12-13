import React, { type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock("@/features/github/linkable-installations", () => ({
  loadLinkableGitHubInstallations: mocked.load,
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
    expect(markup).toContain("Already installed for another workspace? Link it");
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
    const forms = markup.match(/<form[^>]*>.*?<\/form>/g) ?? [];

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

  it("renders nothing when there is no installation to link", async () => {
    expect(
      await GitHubLinkExistingForm({
        installations: [],
        source: "settings",
        workspaceId: WORKSPACE_ID,
      }),
    ).toBeNull();
    expect(
      await GitHubLinkExistingForm({
        installations: Promise.resolve([]),
        source: "settings",
        workspaceId: WORKSPACE_ID,
      }),
    ).toBeNull();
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
  });

  it("streams the manager's linkable installations and hides the link if they cannot load", async () => {
    mocked.load.mockRejectedValue(new Error("unavailable"));

    const slot = GitHubLinkExisting({
      canManage: true,
      github,
      source: "onboarding",
      workspaceId: WORKSPACE_ID,
    }) as ReactElement<{ children: ReactElement<Parameters<typeof GitHubLinkExistingForm>[0]> }>;

    expect(slot.type).toBe(React.Suspense);
    expect(mocked.load).toHaveBeenCalledExactlyOnceWith(WORKSPACE_ID);
    const form = slot.props.children;
    expect(form.type).toBe(GitHubLinkExistingForm);
    expect(form.props).toMatchObject({ source: "onboarding", workspaceId: WORKSPACE_ID });
    expect(await GitHubLinkExistingForm(form.props)).toBeNull();
  });
});
