// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import type { FactoryEditorDocument } from "@/lib/factory-definitions/editor-contracts";

import { FactoryCapabilityProbe } from "./capability-probe";

const id = (suffix: number) => `00000000-0000-4000-8000-${String(suffix).padStart(12, "0")}`;
const endpoint = "/api/workspaces/w/factory-definition/capability-check";
const repositoryId = id(7);
const agent = { provider: "codex", model: "gpt-5.5", effort: "high" } as const;
const stage = (suffix: number, name: string, runtime?: object) => ({
  id: id(suffix),
  name,
  ...(runtime ? { agent: runtime } : {}),
});

function target(stages: ReturnType<typeof stage>[]) {
  return {
    id: id(1),
    kind: "draft",
    digest: "a".repeat(64),
    bundle: { repositoryId, sandboxProvider: "vercel", agent, stages },
  } as unknown as FactoryEditorDocument;
}

function serve(passed: (query: URLSearchParams) => boolean) {
  const reads: string[] = [];
  const posts: unknown[] = [];
  const check = (status: "success" | "error") => ({
    id: id(41),
    checkedAt: "2026-12-01T00:00:00.000Z",
    capabilities: {},
    githubRepositoryId: repositoryId,
    sandboxProvider: "vercel",
    sandboxConnectionRevision: "current",
    status,
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, options?: RequestInit) => {
      if (options?.method === "POST") {
        posts.push(JSON.parse(String(options.body)));
        return Response.json({ check: check("success") });
      }
      reads.push(input);
      const query = new URL(input, "http://localhost").searchParams;
      return Response.json({ check: passed(query) ? check("success") : null });
    }),
  );
  return { reads, posts };
}

function renderProbe(
  document: FactoryEditorDocument,
  onCurrentChange?: (current: boolean | null) => void,
) {
  return render(
    <FactoryCapabilityProbe
      canManage
      connectionRevision="current"
      definitionEndpoint={endpoint}
      onCurrentChange={onCurrentChange}
      repositories={[{ id: repositoryId, fullName: "acme/app", isArchived: false }]}
      sandboxConnected
      setFlashMessage={() => undefined}
      target={document}
      workspaceId="w"
    />,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("keeps one check without runtime parameters when no stage has its own runtime", async () => {
  const { reads, posts } = serve(() => false);
  renderProbe(target([stage(2, "Plan"), stage(3, "Build")]));
  const run = screen.getByRole("button", { name: "Run sandbox check" });
  await waitFor(() => expect(run).toBeEnabled());
  expect(screen.queryByRole("list", { name: "Runtimes to check" })).toBeNull();
  expect(screen.queryByText(/runtimes checked/)).toBeNull();
  expect(reads).toEqual([`${endpoint}?draftId=${id(1)}&repositoryId=${repositoryId}`]);
  fireEvent.click(run);
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]).toEqual({ target: { kind: "draft", id: id(1) }, repositoryId });
});

it("checks each declared runtime separately and counts the current ones", async () => {
  const sonnet = { provider: "claude-code", model: "claude-sonnet-4-6", effort: null };
  const { reads, posts } = serve((query) => query.get("agentProvider") === "codex");
  const onCurrentChange = vi.fn();
  renderProbe(
    target([stage(2, "Plan"), stage(3, "Build", sonnet), stage(4, "Review", sonnet)]),
    onCurrentChange,
  );
  // Unknown until every runtime's check has loaded.
  expect(onCurrentChange).toHaveBeenLastCalledWith(null);

  const rows = within(screen.getByRole("list", { name: "Runtimes to check" })).getAllByRole(
    "listitem",
  );
  expect(rows).toHaveLength(2);
  expect(within(rows[0]!).getByRole("heading", { name: "Codex · gpt-5.5" })).toBeVisible();
  expect(within(rows[0]!).getByText("Factory default · Plan")).toBeVisible();
  expect(
    within(rows[1]!).getByRole("heading", { name: "Claude Code · claude-sonnet-4-6" }),
  ).toBeVisible();
  expect(within(rows[1]!).getByText("Build, Review")).toBeVisible();
  // The repository is shown once for every runtime.
  expect(screen.getAllByText("acme/app")).toHaveLength(1);

  expect(await screen.findByText(/1 of 2 runtimes checked\./)).toHaveTextContent(
    "Publishing needs a passing check for each runtime this definition uses.",
  );
  // Reported from an effect after the summary commits, so wait for it.
  await waitFor(() => expect(onCurrentChange).toHaveBeenLastCalledWith(false));
  expect(reads).toEqual(
    expect.arrayContaining([
      `${endpoint}?draftId=${id(1)}&repositoryId=${repositoryId}&agentProvider=codex&agentModel=gpt-5.5`,
      `${endpoint}?draftId=${id(1)}&repositoryId=${repositoryId}&agentProvider=claude-code&agentModel=claude-sonnet-4-6`,
    ]),
  );

  const run = within(rows[1]!).getByRole("button", { name: "Run sandbox check" });
  expect(run).toHaveAccessibleDescription("Claude Code · claude-sonnet-4-6");
  await waitFor(() => expect(run).toBeEnabled());
  fireEvent.click(run);
  await screen.findByText("2 of 2 runtimes checked.");
  // Reported from an effect after the summary commits, so wait for it.
  await waitFor(() => expect(onCurrentChange).toHaveBeenLastCalledWith(true));
  expect(posts).toEqual([
    {
      target: { kind: "draft", id: id(1) },
      repositoryId,
      runtime: { provider: "claude-code", model: "claude-sonnet-4-6" },
    },
  ]);
});
