// @vitest-environment jsdom

import { act, cleanup, fireEvent, render } from "@testing-library/react";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import { setUpOverlayDom } from "@/components/ui/overlay-dom.fixtures";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import type { CreateSessionInput, CreateSessionResult } from "@/features/sessions/client";
import { CreateSessionDialog } from "@/features/sessions/create-session-dialog";
import {
  loadSessionRepositories,
  resetSessionRepositoryCacheForTests,
} from "@/features/sessions/session-repository-cache";

const server = vi.hoisted(() => ({
  createSessionFromClient: vi.fn<(input: CreateSessionInput) => Promise<CreateSessionResult>>(),
  loadSessionRepositoryOptionsFromClient: vi.fn(async () => ({
    defaultGithubRepositoryId: "repo-1",
    factoryId: "00000000-0000-4000-8000-000000000001",
    linearIssueLinking: true,
    pipelineId: "pipeline",
    repositoryOptions: [{ fullName: "acme/app", id: "repo-1" }],
    stageOptions: [
      {
        description: "",
        id: "00000000-0000-4000-8000-000000000100",
        name: "Plan",
        position: 1,
        slug: "plan",
      },
    ],
  })),
}));
vi.mock("@/features/sessions/client", async (importActual) => ({
  ...(await importActual<typeof import("@/features/sessions/client")>()),
  ...server,
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/w/acme/sessions",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
}));

setUpOverlayDom();
const settle = () => act(async () => void (await new Promise(setImmediate)));
const prompt = () => document.querySelector<HTMLTextAreaElement>("#session-prompt")!;

const ways = {
  form: () => fireEvent.submit(prompt().form!),
  shortcut: () => fireEvent.keyDown(prompt(), { ctrlKey: true, key: "Enter" }),
};
const way = fc.constantFrom(...(Object.keys(ways) as (keyof typeof ways)[]));

describe("New session dialog", () => {
  // Fix: 07fec74d (#267)
  it("sends one request for any burst of submits, in one frame or later, while the first is unanswered", async () => {
    const factory = { id: "00000000-0000-4000-8000-000000000001", name: "Default factory" };
    await fc.assert(
      fc.asyncProperty(
        fc.array(way, { maxLength: 4, minLength: 2 }),
        fc.array(way, { maxLength: 2 }),
        async (sameFrame, later) => {
          cleanup();
          resetSessionRepositoryCacheForTests();
          server.createSessionFromClient.mockReset().mockReturnValue(new Promise(() => undefined));
          vi.stubGlobal("fetch", async () =>
            Response.json({ definitionDigest: "d".repeat(64), options: [] }),
          );
          await loadSessionRepositories({
            factoryId: factory.id,
            userId: "user-1",
            workspaceId: "workspace-1",
          });
          render(
            <OverlayProvider>
              <CreateSessionDialog
                creationScope={{ factory, kind: "pinned" }}
                onClose={() => undefined}
                onPreviewChange={() => undefined}
                onReopen={() => undefined}
                open
                userId="user-1"
                workspaceId="workspace-1"
              />
            </OverlayProvider>,
          );
          await settle();
          fireEvent.change(prompt(), { target: { value: "Fix the login page" } });

          await act(async () => sameFrame.forEach((name) => ways[name]()));
          for (const name of later) await act(async () => void ways[name]());
          await settle();
          expect(server.createSessionFromClient).toHaveBeenCalledTimes(1);
        },
      ),
      { numRuns: 10 },
    );
  });
});
