// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import type { ComponentProps } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { setUpOverlayDom } from "@/components/ui/overlay-dom.fixtures";

import { ContextRegistration, ContextSyncAction } from "./content-actions";

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const id = (n: number) => `57800000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const scope = { workspaceId: id(1), factoryId: id(2), workspaceSlug: "atlas" };
const sourceId = id(3);
type Option = ComponentProps<typeof ContextRegistration>["options"][number];

setUpOverlayDom();
beforeEach(() => vi.clearAllMocks());

function answerWith(answer: () => Response) {
  const requests: unknown[] = [];
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    requests.push(JSON.parse(String(init.body)));
    return answer();
  });
  return requests;
}

function syncButton(props: Partial<ComponentProps<typeof ContextSyncAction>> = {}) {
  render(
    <ContextSyncAction
      canSync
      currentRevisionId={null}
      placement="page"
      scope={scope}
      sourceId={sourceId}
      {...props}
    />,
  );
  return screen.getByRole("button", { name: "Sync source" });
}

function choose(label: string) {
  fireEvent.click(screen.getByLabelText("Repository and grant", { selector: "[role=combobox]" }));
  fireEvent.click(screen.getByText(new RegExp(`^${label} `), { selector: "[role=option] *" }));
}

async function submitPath() {
  fireEvent.change(screen.getByLabelText("File path in repository"), {
    target: { value: "docs/design.md" },
  });
  await act(async () => {
    fireEvent.submit(screen.getByRole("button", { name: "Add source" }).closest("form")!);
  });
}

const grant = {
  expiresAt: "2032-01-02T12:00:00.000Z",
  principalName: "Docs reader",
  published: false,
};
const option = (repository: number, grantId: number, version: number): Option => ({
  grant,
  grant_id: id(200 + grantId),
  grant_version: version,
  repository_full_name: `atlas/r${repository}g${grantId}v${version}`,
  repository_id: id(100 + repository),
});

/** The codes the context-sources route sends, codes it does not send, and no code. */
const failureCode = fc.oneof(
  {
    arbitrary: fc.constantFrom(
      "sync_in_progress",
      "sync_result_unavailable",
      "registration_conflict",
      "registration_access_unavailable",
      "factory_archived",
      "source_unavailable",
      "access_revoked",
      "deleted",
    ),
    weight: 6,
  },
  { arbitrary: fc.constantFrom(undefined, "", "conflict"), weight: 1 },
);
const failure = fc.record({
  code: failureCode,
  error: fc.string({ minLength: 1, maxLength: 60 }),
  existingSourceId: fc.option(fc.uuid(), { nil: undefined }),
  status: fc.constantFrom(409, 409, 400, 403, 404, 410, 422),
});

describe("context source failures", () => {
  // Fix: 422c1cb5 (#828)
  it("shows the server's own message for every rejected sync, and refreshes or offers a refresh by its code", async () => {
    await fc.assert(
      fc.asyncProperty(failure, async ({ status, ...body }) => {
        vi.clearAllMocks();
        answerWith(() => Response.json(body, { status }));
        try {
          const sync = syncButton();
          await act(async () => fireEvent.click(sync));
          expect(screen.getByRole("alert").textContent).toBe(body.error);
          const waits = ["sync_in_progress", "sync_result_unavailable"].includes(body.code ?? "");
          expect(Boolean(screen.queryByRole("button", { name: "Refresh source" }))).toBe(waits);
          const gone = ["access_revoked", "deleted", "source_unavailable", "factory_archived"];
          expect(router.refresh).toHaveBeenCalledTimes(gone.includes(body.code ?? "") ? 1 : 0);
        } finally {
          cleanup();
        }
      }),
      { numRuns: 40 },
    );
  }, 20_000);

  // Fix: 422c1cb5 (#828)
  it("shows the server's own message for every rejected registration, and links the source or grants its code names", async () => {
    await fc.assert(
      fc.asyncProperty(failure, async ({ status, ...body }) => {
        answerWith(() => Response.json(body, { status }));
        try {
          render(<ContextRegistration options={[option(1, 1, 1)]} scope={scope} />);
          choose("atlas/r1g1v1");
          await submitPath();
          expect(screen.getByRole("alert").textContent).toBe(body.error);
          const existing = screen.queryByRole("link", { name: "Open existing source" });
          const expected =
            body.code === "registration_conflict" ? (body.existingSourceId ?? null) : null;
          const href = existing && new URL(existing.getAttribute("href")!, "https://wallie.test");
          expect(href && href.searchParams.get("source")).toBe(expected);
          expect(Boolean(screen.queryByRole("link", { name: "Review repository grants" }))).toBe(
            body.code === "registration_access_unavailable",
          );
        } finally {
          cleanup();
        }
      }),
      { numRuns: 60 },
    );
  }, 20_000);
});

describe("context source sync", () => {
  // Fix: 422c1cb5 (#828)
  it("reports success only when the sync answer says synced, and an error for every other status", async () => {
    const status = fc.oneof(
      fc.constantFrom("stale", "upstream_deleted", "access_revoked", "deleted", "pending"),
      fc.constant("synced"),
      fc.constantFrom("Synced", "syncing", "unsynced", ""),
      fc.string({ maxLength: 12 }),
    );
    const view = fc.record({
      currentRevisionId: fc.constantFrom(null, id(4)),
      pinnedRevisionId: fc.constantFrom(undefined, id(4), id(5)),
      placement: fc.constantFrom("page" as const, "row" as const),
      selectedIsCurrent: fc.boolean(),
    });
    await fc.assert(
      fc.asyncProperty(status, view, async (status, view) => {
        answerWith(() => Response.json({ source: { id: sourceId, status } }));
        try {
          const sync = syncButton(view);
          await act(async () => fireEvent.click(sync));
          const succeeded = status === "synced";
          expect(screen.queryAllByRole("alert")).toHaveLength(succeeded ? 0 : 1);
          expect(screen.queryAllByText(/^Source synced\./)).toHaveLength(succeeded ? 1 : 0);
        } finally {
          cleanup();
        }
      }),
      { numRuns: 40 },
    );
  }, 20_000);
});

describe("context source registration", () => {
  const key = (o: Option) => `${o.repository_id}/${o.grant_id}/${o.grant_version}`;
  const small = fc.integer({ max: 3, min: 1 });
  const refreshed = fc
    .uniqueArray(
      fc.tuple(small, small, small).map(([r, g, v]) => option(r, g, v)),
      { maxLength: 5, minLength: 2, selector: key },
    )
    .chain((offered) =>
      fc.record({
        before: fc.shuffledSubarray(offered, { minLength: 1 }),
        after: fc.shuffledSubarray(offered, { minLength: 1 }),
        pick: fc.nat(),
      }),
    );

  // Fix: 422c1cb5 (#828)
  it("registers exactly the selected repository, grant and version however the choices refresh, or nothing once it is gone", async () => {
    await fc.assert(
      fc.asyncProperty(refreshed, async ({ before, after, pick }) => {
        const requests = answerWith(() => Response.json({ source: { id: sourceId } }));
        const selected = before[pick % before.length]!;
        try {
          const view = render(<ContextRegistration options={before} scope={scope} />);
          choose(selected.repository_full_name);
          view.rerender(<ContextRegistration options={after} scope={scope} />);
          await submitPath();
          expect(requests).toEqual(
            after.some((candidate) => key(candidate) === key(selected))
              ? [
                  {
                    action: "register",
                    filePath: "docs/design.md",
                    grantId: selected.grant_id,
                    grantVersion: selected.grant_version,
                    repositoryId: selected.repository_id,
                  },
                ]
              : [],
          );
        } finally {
          cleanup();
        }
      }),
      { numRuns: 40 },
    );
  }, 20_000);
});
