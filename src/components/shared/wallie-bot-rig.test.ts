import { describe, expect, it } from "vitest";
import {
  attendWallie,
  createWallieBotSim,
  pokeWallieSim,
  REVIEW_SETTLED_INTERVAL,
  settledWallieBot,
  type WallieBotSim,
} from "./wallie-bot-rig";
import { WALLIE_LOOK_SHAPES } from "./wallie-looks";
import { setWallieMood, stepWallie, type WallieMood, wallieGeometry } from "./wallie-rig";

function seeded(seed = 7) {
  return () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
}

/** Run a bot for `seconds`, keeping its attention on `offset` (pixels from its centre). */
function run(sim: WallieBotSim, seconds: number, offset: { x: number; y: number } | null) {
  for (let frame = 0; frame < seconds * 60; frame++) {
    attendWallie(sim, offset, 1 / 60);
    stepWallie(sim, 1 / 60);
  }
}

describe("wallie bot rig", () => {
  it("turns eyes and head toward the focus point", () => {
    const right = createWallieBotSim("idle", [1, 1], seeded());
    const left = createWallieBotSim("idle", [1, 1], seeded());
    run(right, 1.5, { x: 400, y: 0 });
    run(left, 1.5, { x: -400, y: 0 });
    expect(right.attn).toBeGreaterThan(0.99);
    expect(right.x.lookX).toBeGreaterThan(0.7);
    expect(right.x.turn).toBeGreaterThan(0.5);
    expect(left.x.lookX).toBeLessThan(-0.7);
    expect(left.x.turn).toBeLessThan(-0.5);
    const [eye] = wallieGeometry(right).eyes;
    const [restingEye] = settledWallieBot("idle").eyes;
    expect(eye.x).toBeGreaterThan(restingEye.x + 10);

    const below = createWallieBotSim("idle", [1, 1], seeded());
    run(below, 1.5, { x: 0, y: 400 });
    expect(below.x.lookY).toBeGreaterThan(0.7);
  });

  it("looks only part of the way at a point close to its centre", () => {
    const near = createWallieBotSim("idle", [1, 1], seeded());
    run(near, 1.5, { x: 30, y: 0 });
    expect(near.ax).toBeCloseTo(30 / 90);
  });

  it("lets attention fade once the focus is gone", () => {
    const sim = createWallieBotSim("idle", [1, 1], seeded());
    run(sim, 1, { x: 400, y: 0 });
    run(sim, 2, null);
    expect(sim.attn).toBeLessThan(0.01);
    expect(Math.abs(sim.x.turn)).toBeLessThan(0.5);
  });

  it.each<WallieMood>(["sleeping", "working", "thinking"])(
    "ignores the focus point while %s",
    (mood) => {
      const watched = createWallieBotSim(mood, [1, 1], seeded());
      const alone = createWallieBotSim(mood, [1, 1], seeded());
      run(watched, 1.5, { x: 400, y: -300 });
      run(alone, 1.5, null);
      expect(watched.x.lookX).toBeCloseTo(alone.x.lookX, 6);
      expect(watched.x.lookY).toBeCloseTo(alone.x.lookY, 6);
      expect(watched.x.turn).toBeCloseTo(alone.x.turn, 6);
    },
  );

  it("hops and blinks when poked, and only stirs while asleep", () => {
    const sim = createWallieBotSim("idle", [1, 1], seeded());
    run(sim, 0.5, null);
    pokeWallieSim(sim);
    expect(sim.blinkAt).toBe(sim.t);
    let highest = 0;
    for (let frame = 0; frame < 30; frame++) {
      stepWallie(sim, 1 / 60);
      highest = Math.min(highest, sim.jump);
    }
    expect(highest).toBeLessThan(-10);

    const asleep = createWallieBotSim("sleeping", [1, 1], seeded());
    pokeWallieSim(asleep);
    expect(asleep.v.tilt).toBeLessThan(0);
    for (let frame = 0; frame < 30; frame++) {
      stepWallie(asleep, 1 / 60);
      expect(asleep.jump).toBe(0);
    }
  });

  it("gives each look its eye proportions, at rest and in motion", () => {
    const classic = settledWallieBot("idle").eyes[0];
    const visorScale = WALLIE_LOOK_SHAPES.visor.eyeScale;
    const visor = settledWallieBot("idle", visorScale).eyes[0];
    expect(visor.width).toBeCloseTo(classic.width * visorScale[0], 1);
    expect(visor.height).toBeCloseTo(classic.height * visorScale[1], 1);

    const sim = createWallieBotSim("idle", WALLIE_LOOK_SHAPES.dot.eyeScale, seeded());
    run(sim, 2, null);
    expect(sim.x.ew).toBeCloseTo(34 * WALLIE_LOOK_SHAPES.dot.eyeScale[0], 0);
    expect(sim.x.eh).toBeCloseTo(42 * WALLIE_LOOK_SHAPES.dot.eyeScale[1], 0);
  });

  it("hops often when a review starts, then settles to one hop every few seconds", () => {
    const sim = createWallieBotSim("idle", [1, 1], seeded());
    run(sim, 1, null);
    setWallieMood(sim, "review");
    const start = sim.t;
    const hops: number[] = [];
    let last = sim.hopAt;
    for (let frame = 0; frame < 40 * 60; frame++) {
      sim.quiet = 0; // Someone is around, so it does not rest.
      stepWallie(sim, 1 / 60);
      if (sim.hopAt !== last) hops.push((last = sim.hopAt) - start);
    }
    const early = hops.filter((at) => at < 6);
    expect(early.length).toBeGreaterThanOrEqual(2);
    const late = hops.filter((at) => at > 10);
    const gaps = late.slice(1).map((at, index) => at - late[index]!);
    expect(gaps.length).toBeGreaterThanOrEqual(2);
    for (const gap of gaps) expect(gap).toBeCloseTo(REVIEW_SETTLED_INTERVAL, 0);
  });

  it("starts bots at different points in their cycles", () => {
    const random = seeded();
    const a = createWallieBotSim("idle", [1, 1], random);
    const b = createWallieBotSim("idle", [1, 1], random);
    expect(a.t).not.toBe(b.t);
    expect(a.nextBlink).toBeGreaterThan(a.t);
  });
});
