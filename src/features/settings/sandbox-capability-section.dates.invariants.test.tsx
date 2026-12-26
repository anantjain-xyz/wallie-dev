import fc from "fast-check";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { WorkspaceGitHubData } from "@/features/github/data";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

type Runtime = { locale: string; timeZone: string };
const SERVER: Runtime = { locale: "en-US", timeZone: "UTC" };
const BROWSERS: Runtime[] = [
  { locale: "en-US", timeZone: "America/Los_Angeles" },
  { locale: "en-GB", timeZone: "UTC" },
  { locale: "de-DE", timeZone: "Asia/Kolkata" },
  { locale: "ar-EG", timeZone: "Pacific/Auckland" },
];

const DateTimeFormat = Intl.DateTimeFormat;
const METHODS = ["toLocaleString", "toLocaleDateString", "toLocaleTimeString"] as const;
const originals = METHODS.map((method) => Date.prototype[method]);

/** Makes a runtime's own locale and time zone what formatting uses when code names neither. */
function enter({ locale, timeZone }: Runtime) {
  vi.restoreAllMocks();
  vi.spyOn(Intl, "DateTimeFormat").mockImplementation(function (locales, options) {
    return new DateTimeFormat(locales ?? locale, { timeZone, ...options });
  } as typeof Intl.DateTimeFormat);
  METHODS.forEach((method, index) =>
    vi.spyOn(Date.prototype, method).mockImplementation(function (
      this: Date,
      locales?: Intl.LocalesArgument,
      options?: Intl.DateTimeFormatOptions,
    ) {
      return originals[index].call(this, locales ?? locale, { timeZone, ...options });
    }),
  );
}

/** Loads the section inside a runtime, so that formatters made at import belong to it too. */
async function loadIn(runtime: Runtime) {
  enter(runtime);
  vi.resetModules();
  const { SandboxCapabilitySection } =
    await import("@/features/settings/sandbox-capability-section");
  return (checkedAt: string) => {
    enter(runtime);
    return renderToStaticMarkup(
      <SandboxCapabilitySection
        canManage
        initialCheck={{
          capabilities: {},
          checkedAt,
          errorText: null,
          githubRepositoryId: "11111111-1111-4111-8111-111111111111",
          id: "check-1",
          sandboxProvider: "vercel",
          sandboxVercelProjectId: null,
          sandboxVercelTeamId: null,
          status: "success",
        }}
        repositories={[]}
        sandboxConnected
        setFlashMessage={() => {}}
        workspaceId="00000000-0000-4000-8000-000000000001"
      />,
    );
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
});

const moment = fc.date({
  max: new Date("2099-12-31T23:59:59Z"),
  min: new Date("2020-01-01T00:00:00Z"),
  noInvalidDate: true,
});

describe("saved dates in settings", () => {
  const github = (updatedAt: string): WorkspaceGitHubData => ({
    installation: {
      appId: 1,
      id: "installation",
      installationId: 1,
      installationUrl: "https://github.com/apps/wallie",
      permissions: {},
      suspended: false,
      targetName: "acme",
      targetType: "Organization",
      updatedAt,
    },
    missingAppKeys: [],
    // Settings shows the installation's date with the configuration details.
    missingWebhookKeys: ["GITHUB_WEBHOOK_SECRET"],
    primaryProfile: null,
    repositories: [],
  });
  /** Each section that shows a saved date, loaded inside a runtime. */
  const sections: Record<string, () => Promise<(value: string) => ReactNode>> = {
    "GitHub installation": async () => {
      const { GitHubConnectionPanel } = await import("@/features/github/github-connection-panel");
      return (value) => (
        <GitHubConnectionPanel canManage github={github(value)} workspaceId="workspace" />
      );
    },
    "GitHub installation in setup": async () => {
      const { GitHubConnectionPanel } = await import("@/features/github/github-connection-panel");
      return (value) => (
        <GitHubConnectionPanel
          canManage
          github={github(value)}
          source="onboarding"
          workspaceId="workspace"
        />
      );
    },
    invitations: async () => {
      const { WorkspaceInvitationsSection } =
        await import("@/features/settings/workspace-invitations-section");
      const { OverlayProvider } = await import("@/components/ui/overlay-provider");
      return (value) => (
        <OverlayProvider>
          <WorkspaceInvitationsSection
            snapshot={{
              asOf: 0,
              invitations: [
                {
                  acceptedAt: null,
                  acceptedByMemberId: null,
                  createdAt: value,
                  email: "ada@example.test",
                  expiresAt: value,
                  fullName: null,
                  id: "invitation",
                  invitedByMemberId: null,
                  lastSentAt: value,
                  revokedAt: null,
                  role: "member",
                  status: "pending",
                  updatedAt: value,
                  workspaceId: "workspace",
                },
              ],
            }}
            workspaceId="workspace"
          />
        </OverlayProvider>
      );
    },
    "Linear key": async () => {
      const { LinearKeyControls } = await import("@/features/settings/linear-key-controls");
      return (value) => (
        <LinearKeyControls
          canManage
          linearSecret={{
            createdAt: value,
            createdByMemberId: null,
            id: "secret",
            key: "LINEAR_API_KEY",
            updatedAt: value,
            valuePreview: "lin_…abcd",
            workspaceId: "workspace",
          }}
          workspaceId="workspace"
        />
      );
    },
  };

  it.each(Object.keys(sections))(
    "renders the same first markup for %s on a server and in browsers of other locales and time zones",
    async (name) => {
      const load = async (runtime: Runtime) => {
        enter(runtime);
        vi.resetModules();
        const section = await sections[name]!();
        return (value: string) => {
          enter(runtime);
          return renderToStaticMarkup(section(value));
        };
      };
      const onServer = await load(SERVER);
      const inBrowsers: ((value: string) => string)[] = [];
      for (const browser of BROWSERS) inBrowsers.push(await load(browser));
      fc.assert(
        fc.property(moment, (date) => {
          const value = date.toISOString();
          const server = onServer(value);
          expect(server).toContain(`${date.getUTCFullYear()}`);
          inBrowsers.forEach((render, index) =>
            expect(render(value), JSON.stringify(BROWSERS[index])).toBe(server),
          );
        }),
        { numRuns: 20 },
      );
    },
  );
});

describe("sandbox capability check time", () => {
  // Fix: ca1607fc (#214)
  it("renders the same first markup for a check on a server and in browsers of other locales and time zones", async () => {
    const onServer = await loadIn(SERVER);
    const inBrowsers: ((checkedAt: string) => string)[] = [];
    for (const browser of BROWSERS) inBrowsers.push(await loadIn(browser));

    fc.assert(
      fc.property(moment, (checkedAt) => {
        const value = checkedAt.toISOString();
        const server = onServer(value);
        expect(server).toContain(`${checkedAt.getUTCFullYear()}`);
        inBrowsers.forEach((render, index) =>
          expect(render(value), JSON.stringify(BROWSERS[index])).toBe(server),
        );
      }),
      { numRuns: 40 },
    );
  });
});
