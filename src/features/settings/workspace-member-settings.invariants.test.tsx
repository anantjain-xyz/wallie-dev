import fc from "fast-check";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type {
  SettingsInitialData,
  SettingsSetupData,
  SettingsWorkspaceProfile,
  WorkspaceInvitationsSnapshot,
} from "@/features/settings/data";
import {
  WorkspaceMemberSettings,
  WorkspacePersonalProfile,
} from "@/features/settings/workspace-member-settings";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/features/settings/islands/workspace-islands", () => ({
  WorkspaceInvitationsIsland: () => <p>Invitations data</p>,
  WorkspaceMembersIsland: () => <p>Members data</p>,
  WorkspaceProfileIsland: () => <p>Profile data</p>,
}));

const READS = ["setup", "invitations", "profile"] as const;
type Read = (typeof READS)[number];
const SECTIONS: Record<Read, { data: string; error: string }> = {
  invitations: { data: "Invitations data", error: "Could not load invitations." },
  profile: { data: "Profile data", error: "Could not load your profile." },
  setup: { data: "Members data", error: "Could not load active members." },
};

async function renderReads(reads: Record<Read, Promise<unknown>>, canManage: boolean) {
  const stream = await renderToReadableStream(
    <>
      <WorkspaceMemberSettings
        initialData={
          {
            canManage,
            currentMember: { id: "member-1" },
            workspace: { id: "workspace-1" },
          } as SettingsInitialData
        }
        invitations={reads.invitations as Promise<WorkspaceInvitationsSnapshot>}
        setup={reads.setup as Promise<SettingsSetupData>}
      />
      <WorkspacePersonalProfile profile={reads.profile as Promise<SettingsWorkspaceProfile>} />
    </>,
  );
  await stream.allReady;
  return (await new Response(stream).text()).replaceAll(/<!--.*?-->/gu, "");
}

const subsets = READS.reduce<Read[][]>(
  (sets, read) => [...sets, ...sets.map((set) => [...set, read])],
  [[]],
);

describe("workspace members, invitations and profile", () => {
  // Fix: e34b082c (#837)
  it("shows an error for exactly the reads that failed and the data of every other one, in whatever order they finish", async () => {
    for (const failed of subsets) {
      for (const canManage of [true, false]) {
        await fc.assert(
          fc.asyncProperty(fc.scheduler(), async (scheduler) => {
            const reads = Object.fromEntries(
              READS.map((read) => {
                const result = scheduler
                  .schedule(Promise.resolve(), read)
                  .then(() =>
                    failed.includes(read)
                      ? Promise.reject(new Error(read))
                      : { workspaceMembers: [] },
                  );
                void result.catch(() => undefined);
                return [read, result];
              }),
            ) as Record<Read, Promise<unknown>>;
            const [html] = await Promise.all([renderReads(reads, canManage), scheduler.waitAll()]);

            for (const read of READS) {
              const shown = read !== "invitations" || canManage;
              expect(html.includes(SECTIONS[read].data), `${read} data`).toBe(
                shown && !failed.includes(read),
              );
              expect(html.includes(SECTIONS[read].error), `${read} error`).toBe(
                shown && failed.includes(read),
              );
            }
          }),
          { numRuns: 4 },
        );
      }
    }
  });
});
