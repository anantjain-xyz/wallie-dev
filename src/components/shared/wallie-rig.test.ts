import { describe, expect, it } from "vitest";
import {
  createWallieSim,
  settledWallie,
  setWallieMood,
  stepWallie,
  wallieGeometry,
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
