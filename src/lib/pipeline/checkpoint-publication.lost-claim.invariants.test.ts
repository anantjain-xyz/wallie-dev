import { createHash } from "node:crypto";

import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SourceRestoreInput } from "./source-delivery-git-core";

const mocked = vi.hoisted(() => ({ push: vi.fn(), pullRequests: vi.fn() }));
const bytes = Buffer.from("# v2 git bundle\n\nobjects");
vi.mock("./source-delivery", () => ({
  readSourceDeliveryBundle: async () => bytes,
  resolveSourceDeliveryRepository: async () => ({
    delivery: { repository_full_name: "acme/app" },
    token: "token",
  }),
}));
vi.mock("./source-delivery-sandbox", () => ({ restoreAndPushSourceInSandbox: mocked.push }));
vi.mock("./canonical-pr-publisher", () => ({ drainCanonicalPullRequests: mocked.pullRequests }));

import { drainCheckpointPublications, publishSessionCheckpoint } from "./checkpoint-publication";
import { InMemoryDatabase, type Row } from "./processor-world.fixtures";
import { SOURCE_CHECKPOINT_REF } from "./source-checkpoint";
import { restoreAndPushSourceWithWorkspace } from "./source-delivery-git-core";

const runId = "00000000-0000-4000-8000-000000000001";
const [baseSha, headSha, winnerSha] = ["a", "b", "c"].map((digit) => digit.repeat(40)) as [
  string,
  string,
  string,
];
const sharedBranch = "refs/heads/wallie/session-7-build";
const ownRef = `refs/wallie/checkpoints/${runId}/${headSha}`;
/** Both generations started from the base commit. */
const contains = (sha: string, ancestor: string) => sha === ancestor || ancestor === baseSha;

/** What ends the generation's claim leaves the session like this. */
const afterLoss = {
  canceled: { phase_status: "rejected" },
  archived: { archived_at: "2026-09-03T00:00:00Z" },
  replaced: {
    phase_status: "awaiting_review",
    current_artifact_version: 4,
    markdown: "The winner's version 4",
  },
};
type Loss = keyof typeof afterLoss;
type Generation = typeof generationArb extends fc.Arbitrary<infer T> ? T : never;

/** One generation publishing its checkpoint, the session's database and the GitHub remote. */
class World {
  steps = 0;
  lost = false;
  readonly session: Row = {
    id: "session",
    phase_status: "in_progress",
    archived_at: null,
    current_artifact_version: 3,
    markdown: "Version 3",
  };
  private readonly publication: Row = {
    run_id: runId,
    workspace_id: "workspace",
    session_id: "session",
    job_id: "job",
    attempt_count: 2,
    publication_attempt_count: 0,
    retained_ref: ownRef,
    claim_id: null,
    status: "pending",
  };
  private readonly database = new InMemoryDatabase(
    {
      sessions: [this.session],
      session_checkpoint_publications: [this.publication],
      session_source_deliveries: [
        {
          ...this.publication,
          base_sha: baseSha,
          head_sha: headSha,
          branch_name: sharedBranch.replace("refs/heads/", ""),
          bundle_sha256: createHash("sha256").update(bytes).digest("hex"),
        },
      ],
    },
    {
      prepare_session_checkpoint_publication: ({ p_artifact_md }) => {
        this.publication.artifact_md = p_artifact_md;
        return !this.lost;
      },
      claim_session_checkpoint_publication: () => {
        if (this.lost && this.publication.status !== "adopted") this.publication.status = "stale";
        if (this.publication.status !== "pending") return null;
        this.publication.status = "claimed";
        this.publication.claim_id = "claim";
        return "claim";
      },
      assert_session_checkpoint_publication_claim: () => this.owns(),
      release_session_checkpoint_publication: () => {
        this.publication.status = "pending";
        return true;
      },
      adopt_session_checkpoint_publication: () => {
        if (!this.owns()) return false;
        this.publication.status = "adopted";
        Object.assign(this.session, {
          phase_status: "awaiting_review",
          current_artifact_version: 4,
          markdown: this.publication.artifact_md,
        });
        return true;
      },
    },
    () => this.step(),
  );

  constructor(
    readonly refs: Map<string, string>,
    private readonly loss: { kind: Loss; beforeStep: number },
  ) {
    mocked.push.mockImplementation((input: SourceRestoreInput) =>
      restoreAndPushSourceWithWorkspace(input, {
        execGit: (args) => this.git(args),
        createWorkspace: async () => ({
          path: "/tmp/fake",
          writeBundle: async () => {},
          close: async () => {},
        }),
      }),
    );
  }

  get admin() {
    return this.database.client;
  }
  get adopted() {
    return this.publication.status === "adopted";
  }

  private owns() {
    return !this.lost && this.publication.status === "claimed";
  }

  /** Every database call and Git command is one step; the session can be lost before any up to adoption. */
  private step() {
    if (this.steps++ !== this.loss.beforeStep || this.adopted) return;
    this.lost = true;
    Object.assign(this.session, afterLoss[this.loss.kind]);
    if (this.loss.kind === "replaced") this.refs.set(sharedBranch, winnerSha);
  }

  private async git(args: string[]) {
    this.step();
    const output = (stdout: string) => ({ stdout, stderr: "" });
    if (args[1] === "unbundle") return output(`${headSha} ${SOURCE_CHECKPOINT_REF}`);
    if (args[0] === "ls-remote") {
      const sha = this.refs.get(args.at(-1)!);
      return output(sha ? `${sha}\t${args.at(-1)}` : "");
    }
    if (args[0] === "merge-base" && !contains(args[3]!, args[2]!))
      throw Object.assign(new Error("not an ancestor"), { code: 1 });
    if (args[0] === "push") {
      const [sha, ref] = args.at(-1)!.split(/:(.*)/) as [string, string];
      const current = this.refs.get(ref);
      if (current && (args.some((arg) => arg.startsWith("--force")) || !contains(sha, current)))
        throw new Error("rejected");
      this.refs.set(ref, sha);
    }
    return output("");
  }
}

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  mocked.pullRequests.mockResolvedValue({ processed: 0, failed: 0 });
});
afterEach(() => {
  vi.restoreAllMocks();
});

const otherRefsArb = fc.dictionary(
  fc.constantFrom(
    "refs/heads/main",
    "refs/heads/wallie/session-8-build",
    `refs/wallie/checkpoints/00000000-0000-4000-8000-000000000002/${winnerSha}`,
  ),
  fc.constantFrom(baseSha, winnerSha),
);

const generationArb = fc.record({
  sharedBranchHead: fc.option(fc.constant(baseSha), { nil: null }),
  otherRefs: otherRefsArb,
  artifactMarkdown: fc.string({ minLength: 1 }).filter((text) => text.trim() !== ""),
  /** The worker stopped after saving its intent, so maintenance publishes it. */
  maintained: fc.boolean(),
});

describe("checkpoint publication", () => {
  // Fix: 8707ce9b (#408)
  it("never moves the shared branch, and starts no pull request or review for a generation canceled, archived or replaced before any step up to its adoption", async () => {
    let lost = 0;
    /** Publishes once, losing the session before the given step; false once no step is left to lose it at. */
    const publishes = async (
      { sharedBranchHead, otherRefs, artifactMarkdown, maintained }: Generation,
      kind: Loss,
      beforeStep: number,
    ) => {
      mocked.pullRequests.mockClear();
      const refs = new Map(Object.entries(otherRefs));
      if (sharedBranchHead) refs.set(sharedBranch, sharedBranchHead);
      const world = new World(refs, { kind, beforeStep });
      const [refsBefore, sessionBefore] = [Object.fromEntries(refs), { ...world.session }];
      if (maintained) {
        await world.admin.rpc("prepare_session_checkpoint_publication", {
          p_run_id: runId,
          p_expected_artifact_version: 3,
          p_artifact_md: artifactMarkdown,
        });
      } else {
        const result = await publishSessionCheckpoint({
          admin: world.admin,
          runId,
          jobId: "job",
          attemptCount: 2,
          workspaceId: "workspace",
          expectedArtifactVersion: 3,
          artifactMarkdown,
        });
        expect(result === "adopted").toBe(world.adopted);
      }
      await drainCheckpointPublications(world.admin, { limit: 1 });

      const { [ownRef]: retained, ...refsAfter } = Object.fromEntries(world.refs);
      const where = `${kind} before step ${beforeStep}`;
      const replacement = world.lost && kind === "replaced" ? { [sharedBranch]: winnerSha } : {};
      expect(refsAfter, `remote refs, ${where}`).toEqual({ ...refsBefore, ...replacement });
      if (!world.lost) {
        expect([retained, world.session.phase_status, world.session.markdown]).toEqual([
          headSha,
          "awaiting_review",
          artifactMarkdown,
        ]);
        return false;
      }
      lost++;
      expect(mocked.pullRequests, where).not.toHaveBeenCalled();
      expect(world.session, where).toEqual({ ...sessionBefore, ...afterLoss[kind] });
      return true;
    };
    await fc.assert(
      fc.asyncProperty(generationArb, async (generation) => {
        for (const kind of ["canceled", "archived", "replaced"] as const)
          for (let step = 0; await publishes(generation, kind, step); step++);
      }),
      { numRuns: 25, includeErrorInReport: true },
    );
    expect(lost).toBeGreaterThan(25 * 3 * 15);
  });
});
