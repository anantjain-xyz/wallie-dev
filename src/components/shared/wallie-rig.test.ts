import { describe, expect, it } from "vitest";
import {
  createWallieSim,
  settledWallie,
  setWallieMood,
  stepWallie,
  stirWallie,
  wallieGeometry,
  wallieRests,
} from "./wallie-rig";
import { WALLIE_MOODS } from "./wallie-looks";

function seeded(seed = 7) {
  return () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
}

describe("wallie rig", () => {
  it.each(WALLIE_MOODS)("produces finite geometry for %s over ten seconds", (mood) => {
    const sim = createWallieSim(mood, seeded());
    for (let frame = 0; frame < 600; frame++) {
      stepWallie(sim, 1 / 60);
      expect(JSON.stringify(wallieGeometry(sim))).not.toMatch(/NaN|Infinity|undefined/);
      expect(sim.jump).toBeLessThanOrEqual(0);
    }
  });

  it("hops while celebrating and stays grounded while asleep", () => {
    const happy = createWallieSim("happy", seeded());
    const asleep = createWallieSim("sleeping", seeded());
    let highest = 0;
    for (let frame = 0; frame < 240; frame++) {
      stepWallie(happy, 1 / 60);
      stepWallie(asleep, 1 / 60);
      highest = Math.min(highest, happy.jump);
      expect(asleep.jump).toBe(0);
    }
    expect(highest).toBeLessThan(-40);
  });

  it("eases into a new mood instead of snapping", () => {
    const sim = createWallieSim("idle", seeded());
    setWallieMood(sim, "sleeping");
    stepWallie(sim, 1 / 60);
    expect(sim.x.lidTL).toBeGreaterThan(0);
    expect(sim.x.lidTL).toBeLessThan(0.5);
    for (let frame = 0; frame < 180; frame++) stepWallie(sim, 1 / 60);
    expect(sim.x.lidTL).toBeCloseTo(1, 1);
  });

  it("clamps long frames so a background tab cannot fling Wallie", () => {
    const sim = createWallieSim("happy", seeded());
    stepWallie(sim, 30);
    expect(sim.t).toBeCloseTo(1 / 30);
  });

  it("renders a deterministic resting pose for each mood", () => {
    expect(settledWallie("sleeping").closedOpacity).toBe(1);
    expect(settledWallie("idle").closedOpacity).toBe(0);
    expect(settledWallie("happy").sparks).toEqual([]);
    expect(settledWallie("idle")).toEqual(settledWallie("idle"));
  });

  it("lets a caller adjust each frame's target pose", () => {
    const sim = createWallieSim("idle", seeded());
    sim.adjust = (_, target) => {
      target.tilt = 12;
    };
    for (let frame = 0; frame < 180; frame++) stepWallie(sim, 1 / 60);
    expect(sim.x.tilt).toBeCloseTo(12, 0);
  });
});

describe("wallie at rest", () => {
  const settle = (sim: ReturnType<typeof createWallieSim>) => {
    let steps = 0;
    while (!wallieRests(sim) && steps < 3600) {
      stepWallie(sim, 1 / 60);
      steps += 1;
    }
    return steps;
  };
  const ongoing = ["working", "thinking"];

  it.each(WALLIE_MOODS.filter((mood) => !ongoing.includes(mood) && mood !== "sleeping"))(
    "settles from %s into the mood's resting pose within six seconds",
    (mood) => {
      const sim = createWallieSim(mood, seeded());
      expect(settle(sim)).toBeLessThan(6 * 60);
      const drawn = wallieGeometry(sim);
      const still = settledWallie(mood);
      expect(drawn.jump).toBeCloseTo(0);
      expect(drawn.antenna.pingOpacity).toBeCloseTo(0);
      expect(Math.abs(drawn.eyes[0].x - still.eyes[0].x)).toBeLessThan(0.5);
      expect(Math.abs(drawn.eyes[0].height - still.eyes[0].height)).toBeLessThan(0.5);
      expect(Math.abs(drawn.body.y - still.body.y)).toBeLessThan(0.5);
      expect(Math.abs(drawn.antenna.x - still.antenna.x)).toBeLessThan(1);
    },
  );

  it.each(ongoing)("never rests while %s", (mood) => {
    const sim = createWallieSim(mood as "working", seeded());
    expect(settle(sim)).toBe(3600);
  });

  it("rests after the same wall time when frames are slow", () => {
    const sim = createWallieSim("idle", seeded());
    let seconds = 0;
    for (; !wallieRests(sim); seconds += 0.1) stepWallie(sim, 0.1);
    expect(seconds).toBeLessThan(10);
  });

  it("still settles into its pose after the browser stalls mid-hop", () => {
    const sim = createWallieSim("happy", seeded());
    while (sim.jump > -20) stepWallie(sim, 1 / 60);
    stepWallie(sim, 8);
    expect(wallieRests(sim)).toBe(false);
    settle(sim);
    expect(sim.jump).toBeCloseTo(0);
    expect(Math.abs(wallieGeometry(sim).body.y - settledWallie("happy").body.y)).toBeLessThan(0.5);
  });

  it("rests on the same sleep trail whenever it falls asleep, and fades back when woken", () => {
    for (const awake of [0, 0.7, 1.4, 2.1]) {
      const sim = createWallieSim("sleeping", seeded());
      for (let t = 0; t < awake; t += 1 / 60) {
        stepWallie(sim, 1 / 60);
        sim.quiet = 0;
      }
      settle(sim);
      const trail = wallieGeometry(sim).sleepZs;
      settledWallie("sleeping").sleepZs.forEach((z, index) => {
        expect(trail[index].opacity).toBeCloseTo(z.opacity);
        expect(Math.abs(trail[index].x - z.x)).toBeLessThan(1);
        expect(Math.abs(trail[index].y - z.y)).toBeLessThan(1);
      });
      sim.quiet = 0;
      for (let frame = 0, before = trail; frame < 90; frame++) {
        stepWallie(sim, 1 / 60);
        const now = wallieGeometry(sim).sleepZs;
        now.forEach((z, index) => {
          expect(Math.abs(z.opacity - before[index].opacity)).toBeLessThan(0.1);
        });
        before = now;
      }
    }
  });

  it("blinks from rest in a handful of frames and wakes for a new mood", () => {
    const sim = createWallieSim("idle", seeded());
    settle(sim);
    const open = wallieGeometry(sim).eyes[0].height;
    stirWallie(sim);
    let lowest = open;
    let steps = 0;
    for (; !wallieRests(sim); steps += 1) {
      stepWallie(sim, 1 / 60);
      lowest = Math.min(lowest, wallieGeometry(sim).eyes[0].height);
    }
    expect(steps).toBeLessThanOrEqual(13);
    expect(lowest).toBeLessThan(open / 2);
    expect(wallieGeometry(sim).eyes[0].height).toBeCloseTo(open);
    setWallieMood(sim, "happy");
    expect(wallieRests(sim)).toBe(false);
  });

  it("still nudges with a hop now and then while it waits for a review", () => {
    const sim = createWallieSim("review", seeded());
    settle(sim);
    let hops = 0;
    for (let index = 0; index < 20; index++) {
      const before = sim.hopAt;
      stirWallie(sim);
      settle(sim);
      expect(sim.jump).toBe(0);
      if (sim.hopAt !== before) hops += 1;
    }
    expect(hops).toBeGreaterThan(3);
    expect(hops).toBeLessThan(17);
  });
});
