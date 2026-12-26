// @vitest-environment jsdom

import { readFileSync } from "node:fs";

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { WorkspaceGitHubData } from "@/features/github/data";
import { GitHubConnectionPanel } from "@/features/github/github-connection-panel";
import type { FlashMessage } from "@/features/settings/settings-types";

const workspaceId = "00000000-0000-4000-8000-000000000001";

beforeEach(() => {
  // jsdom reports the navigation to GitHub as not implemented.
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function installation(suspended: boolean) {
  return {
    appId: 1,
    id: "installation-1",
    installationId: 2,
    installationUrl: "https://github.com/settings/installations/2",
    permissions: {},
    suspended,
    targetName: "acme",
    targetType: "Organization",
    updatedAt: "2026-05-16T18:00:00.000Z",
  };
}

function github(current: WorkspaceGitHubData["installation"]): WorkspaceGitHubData {
  return {
    installation: current,
    missingAppKeys: [],
    missingWebhookKeys: [],
    primaryProfile: null,
    repositories: [],
  };
}

/** Clicks `button` with `answer` as the server's reply and returns every message shown. */
async function messagesAfter(
  button: string,
  current: WorkspaceGitHubData["installation"],
  answer: { body: unknown; status: number },
  source: "onboarding" | "settings",
) {
  const messages: FlashMessage[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(answer.body, { status: answer.status })),
  );
  render(
    <GitHubConnectionPanel
      canManage
      github={github(current)}
      setFlashMessage={(message) => messages.push(message)}
      source={source}
      workspaceId={workspaceId}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: button }));
  await waitFor(() => {
    expect(fetch).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: button })).toHaveProperty("disabled", false);
  });
  cleanup();
  return messages;
}

const source = fc.constantFrom("onboarding" as const, "settings" as const);
const status = fc.oneof(
  { weight: 4, arbitrary: fc.constant(200) },
  { weight: 1, arbitrary: fc.constantFrom(400, 403, 500, 503) },
);
const installBody = fc.oneof(
  fc.constantFrom({}, { installUrl: null }, { installUrl: "" }, { url: "https://github.com" }),
  fc.webUrl().map((installUrl) => ({ installUrl })),
);

// Fix: 50b65470 (#929)
it("shows an error for every install response that is refused or has no install URL, and none otherwise", async () => {
  await fc.assert(
    fc.asyncProperty(installBody, status, source, async (body, code, from) => {
      const messages = await messagesAfter(
        "Install GitHub App",
        null,
        { body, status: code },
        from,
      );
      const started = code === 200 && "installUrl" in body && Boolean(body.installUrl);
      expect(messages.map((message) => message.kind)).toEqual(started ? [] : ["error"]);
    }),
    { numRuns: 30 },
  );
});

// Fix: 50b65470 (#929)
it("says repositories were refreshed exactly when the refresh succeeds and the installation it returns is not suspended", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.boolean(),
      fc.boolean(),
      status,
      source,
      async (wasSuspended, suspended, code, from) => {
        const messages = await messagesAfter(
          "Refresh repositories",
          installation(wasSuspended),
          { body: { installation: installation(suspended), repositories: [] }, status: code },
          from,
        );
        const kinds = messages.map((message) => message.kind);
        if (code !== 200) expect(kinds).toEqual(["error"]);
        else expect(kinds).toEqual(suspended ? [] : ["success"]);
      },
    ),
    { numRuns: 30 },
  );
});

const guide = readFileSync("docs/deployment/self-hosting.md", "utf8");

/** Repository permissions the self-hosting guide tells an operator to grant, by required level. */
function documentedPermissions() {
  const list = guide.match(/- \*\*Repository permissions:\*\*\n((?: {2}- .*\n)+)/)?.[1] ?? "";
  return list
    .trimEnd()
    .split("\n")
    .map((line) => {
      const [, name, level] = line.match(/^ {2}- \*\*([\w ]+)\*\* → \*\*([^*]+)\*\*/) ?? [];
      return { level, name };
    });
}

// Fix: 437c7d6d (#412)
it("names as write access every repository permission the setup guide requires with write access", () => {
  const permissions = documentedPermissions();
  // Every documented permission must parse, or the comparison below proves nothing.
  expect(permissions.length).toBeGreaterThan(3);
  for (const { level } of permissions) expect(["Read and write", "Read-only"]).toContain(level);
  const writable = permissions.filter((permission) => permission.level === "Read and write");
  expect(writable.length).toBeGreaterThan(0);

  render(<GitHubConnectionPanel canManage github={github(null)} workspaceId={workspaceId} />);
  const notice = screen.getByText(/GitHub App asks|app requests/).textContent ?? "";
  // "read access to repositories, plus write access to pull requests" grants write in one clause only.
  const writeClauses = notice.split(/[,.;]/).filter((clause) => /\bwrite\b/i.test(clause));
  const understated = writable
    .map((permission) => permission.name.toLowerCase())
    .filter((name) => !writeClauses.some((clause) => clause.toLowerCase().includes(name)));
  expect(understated).toEqual([]);
});

it("names every repository and organization permission the setup guide requires", () => {
  const organization = guide.match(/- \*\*Organization permissions:\*\* \*\*(\w+)\*\*/)?.[1];
  expect(organization).toBe("Members");
  render(<GitHubConnectionPanel canManage github={github(null)} workspaceId={workspaceId} />);
  const notice = screen.getByText(/GitHub App asks/).textContent ?? "";
  const missing = [...documentedPermissions().map(({ name }) => name), "organization members"]
    .map((name) => name.toLowerCase())
    .filter((name) => !notice.includes(name));
  expect(missing).toEqual([]);
});
