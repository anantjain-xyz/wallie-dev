// @vitest-environment jsdom

import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";

import { notifySessionRepositoriesChanged } from "@/features/sessions/session-repository-cache-events";

import {
  getSessionRepositorySnapshot,
  invalidateSessionRepositoryCache,
  loadSessionRepositories,
  resetSessionRepositoryCacheForTests,
} from "./session-repository-cache";

afterEach(resetSessionRepositoryCacheForTests);

type Step =
  | { kind: "load"; factory: number; force: boolean }
  | { kind: "change"; factory: number; announce: boolean }
  | { kind: "answer"; read: number; fails: boolean }
  | { kind: "user"; user: number };

const factory = fc.nat(1);
const step = fc.oneof<fc.WeightedArbitrary<Step>[]>(
  { weight: 3, arbitrary: fc.record({ kind: fc.constant("load"), factory, force: fc.boolean() }) },
  {
    weight: 3,
    arbitrary: fc.record({ kind: fc.constant("change"), factory, announce: fc.boolean() }),
  },
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant("answer"),
      read: fc.nat(3),
      fails: fc.oneof({ weight: 3, arbitrary: fc.constant(false) }, fc.constant(true)),
    }),
  },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("user"), user: fc.nat(1) }) },
);

/** Runs `steps` against a server whose version each read sees when it starts. */
async function replay(
  steps: Step[],
  check: (state: { stale: string[]; failed: string[] }) => void,
) {
  resetSessionRepositoryCacheForTests();
  const versions = [0, 0];
  const reads: ((fails: boolean) => void)[] = [];
  let user = 0;
  const key = (index: number) => ({
    factoryId: `factory-${index}`,
    userId: `user-${user}`,
    workspaceId: "workspace",
  });
  const load = ({ factoryId }: { factoryId: string }) =>
    new Promise<Awaited<ReturnType<typeof loadSessionRepositories>>>((resolve, reject) => {
      const seen = `version ${versions[Number(factoryId.at(-1))]}`;
      reads.push((fails) =>
        fails
          ? reject(new Error(seen))
          : resolve({
              defaultGithubRepositoryId: seen,
              factoryId,
              linearIssueLinking: false,
              pipelineId: "pipeline",
              repositoryOptions: [],
              stageOptions: [],
            }),
      );
    });
  const flush = async () => {
    for (let turn = 0; turn < 8; turn++) await Promise.resolve();
  };
  const verify = () => {
    const stale: string[] = [];
    const failed: string[] = [];
    versions.forEach((version, index) => {
      const { data, error, isStale } = getSessionRepositorySnapshot(key(index));
      const now = `version ${version}`;
      if (data && !isStale && data.defaultGithubRepositoryId !== now)
        stale.push(`${index}: ${data.defaultGithubRepositoryId}, now ${now}`);
      if (error !== null && error !== now) failed.push(`${index}: ${error}, now ${now}`);
    });
    check({ stale, failed });
  };

  for (const next of steps) {
    if (next.kind === "load") {
      void loadSessionRepositories(key(next.factory), { force: next.force, load, now: 100 }).catch(
        () => undefined,
      );
    } else if (next.kind === "change") {
      versions[next.factory]! += 1;
      if (next.announce) notifySessionRepositoriesChanged("workspace");
      else invalidateSessionRepositoryCache("workspace", `factory-${next.factory}`);
    } else if (next.kind === "user") {
      user = next.user;
    } else if (reads.length) {
      reads.splice(next.read % reads.length, 1)[0]!(next.fails);
    }
    await flush();
    verify();
  }
  while (reads.length) {
    reads.shift()!(false);
    await flush();
    verify();
  }
}

const history = fc.array(step, { minLength: 3, maxLength: 14, size: "max" });

describe("session repository cache under overlapping reads and changes", () => {
  // Fix: d5ba6e1f (#559)
  it("never keeps as fresh a result whose read began before the last change to that factory", async () => {
    await fc.assert(
      fc.asyncProperty(history, (steps) => replay(steps, ({ stale }) => expect(stale).toEqual([]))),
      { numRuns: 300 },
    );
  });

  // Fix: d5ba6e1f (#559)
  it("never reports the failure of a read that began before the last change to that factory", async () => {
    await fc.assert(
      fc.asyncProperty(history, (steps) =>
        replay(steps, ({ failed }) => expect(failed).toEqual([])),
      ),
      { numRuns: 300 },
    );
  });
});
