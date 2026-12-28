import { SessionWalliePanel } from "@/features/wallie/session-wallie-panel";
import type { WallieSessionData } from "@/features/wallie/types";

const repository = {
  defaultBranch: "main",
  fullName: "acme/wallie",
  htmlUrl: "https://github.com/acme/wallie",
  id: "repository-1",
  isArchived: false,
};

/** The real activity panel for a failed run, with and without the session's repository. */
export function RetryPreview({
  data,
  initialNow,
}: {
  data: WallieSessionData;
  initialNow: string;
}) {
  return (
    <div className="mx-auto w-full max-w-4xl space-y-10 p-4 sm:p-8">
      <h1 className="text-2xl font-semibold">Retrying a failed run</h1>
      {[
        { id: "with-repository", title: "Session with a repository", repository },
        { id: "without-repository", title: "Session without a repository", repository: null },
      ].map((session) => (
        <section key={session.id} aria-label={session.title} className="space-y-3">
          <h2 className="type-annotation text-muted">{session.title}</h2>
          <SessionWalliePanel
            initialData={{ ...data, repository: session.repository }}
            initialNow={initialNow}
            presentation={{
              currentStage: { id: "build", name: "Build", phaseStatus: "in_progress" },
              stopControl: undefined,
            }}
            session={{ archivedAt: null, id: session.id, workspaceId: "failure-proof-workspace" }}
            workspaceSlug="proof"
          />
        </section>
      ))}
    </div>
  );
}
