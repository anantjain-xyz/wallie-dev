import { describe, expect, it, vi } from "vitest";

import { createBotTurnPool } from "./pool";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}

describe("createBotTurnPool", () => {
  it("probes again after each claim, up to the concurrency limit", async () => {
    const runs: Array<Promise<void>> = [];
    const turns = [deferred(), deferred(), deferred()];
    let claims = 0;
    const pool = createBotTurnPool({
      maxConcurrent: 2,
      track: (run) => void runs.push(run()),
      drain: async ({ onClaimed }) => {
        const turn = turns[claims++];
        if (!turn) return false;
        onClaimed();
        await turn.promise;
        return true;
      },
    });

    pool.fill();
    await Promise.resolve();
    expect(claims).toBe(2);
    expect(pool.active()).toBe(2);
    expect(pool.busy()).toBe(true);
    pool.fill();
    expect(claims).toBe(2);

    turns[0]!.resolve();
    await vi.waitFor(() => expect(pool.active()).toBe(1));
    pool.fill();
    await Promise.resolve();
    expect(claims).toBe(3);
    turns[1]!.resolve();
    turns[2]!.resolve();
    await Promise.all(runs);
    expect(pool.active()).toBe(0);
  });

  it("starts nothing while stopping and frees the slot when nothing is ready", async () => {
    const runs: Array<Promise<void>> = [];
    let stopping = true;
    let probes = 0;
    const pool = createBotTurnPool({
      track: (run) => void runs.push(run()),
      isStopping: () => stopping,
      drain: async () => {
        probes++;
        return false;
      },
    });
    pool.fill();
    expect(probes).toBe(0);
    stopping = false;
    pool.fill();
    await Promise.all(runs);
    expect(probes).toBe(1);
    expect(pool.active()).toBe(0);
    expect(pool.busy()).toBe(false);
  });
});
