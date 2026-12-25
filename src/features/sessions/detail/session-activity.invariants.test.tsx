// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SessionActivity } from "@/features/sessions/detail/session-activity";
import { SessionRefreshContext } from "@/features/sessions/detail/session-refresh-context";

const mocked = vi.hoisted(() => ({ createClient: vi.fn(), from: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: mocked.createClient }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const repository = {
  defaultBranch: "main",
  defaultProgrammingLanguage: null,
  fullName: "acme/app",
  htmlUrl: "https://github.com/acme/app",
  id: "repository",
  isArchived: false,
  isPrivate: false,
};

describe("SessionActivity", () => {
  // Fix: 19bec1fb (#422)
  it("offers a retry that requests the data again after every failed load, disabled only while a refresh is already running", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const failure = fc.oneof(
      fc.string().map((message) => new Error(message)),
      fc.record({ code: fc.string(), message: fc.string() }, { noNullPrototype: true }),
      fc.string(),
      fc.constant(undefined),
    );
    await fc.assert(
      fc.asyncProperty(
        failure,
        fc.constantFrom("connecting", "reading"),
        fc.boolean(),
        fc.array(fc.boolean(), { maxLength: 4 }),
        fc.option(fc.constant("2026-07-18T12:00:00.000Z")),
        async (error, step, linked, pendingStates, archivedAt) => {
          cleanup();
          mocked.from.mockImplementation(() => {
            throw error;
          });
          if (step === "connecting") mocked.createClient.mockRejectedValue(error);
          else mocked.createClient.mockResolvedValue({ from: mocked.from, rpc: mocked.from });
          const activity = await SessionActivity({
            archivedAt,
            context: {
              repository: linked ? repository : null,
              sessionGithubRepositoryId: linked ? repository.id : null,
              sessionId: "session",
              workspaceId: "workspace",
            },
            initialNow: "2026-07-18T12:00:00.000Z",
            workspaceSlug: "acme",
          });
          const refresh = vi.fn();
          const page = (pending: boolean) => (
            <SessionRefreshContext.Provider value={{ pending, refresh }}>
              {activity}
            </SessionRefreshContext.Provider>
          );
          const view = render(page(false));
          let requested = 0;
          for (const pending of [false, ...pendingStates]) {
            view.rerender(page(pending));
            const retry = screen.queryByRole("button");
            expect(retry).not.toBeNull();
            fireEvent.click(retry!);
            if (!pending) requested += 1;
            expect(refresh).toHaveBeenCalledTimes(requested);
          }
        },
      ),
      { numRuns: 40 },
    );
  });
});
