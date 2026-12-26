// @vitest-environment jsdom

import { act, cleanup, render } from "@testing-library/react";
import { Profiler } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { Wallie } from "@/components/shared/wallie";
import {
  flashWallie,
  pokeWallie,
  WALLIE_POKE_HOST,
  wallieLookAt,
} from "@/components/shared/wallie-attention";
import { WallieAvatar } from "@/components/shared/wallie-avatar";

let queued: FrameRequestCallback[] = [];
let now = 0;
const observed = new Set<Element>();
let reportVisibility: (target: Element, visible: boolean) => void = () => {};

beforeAll(() => {
  now = performance.now();
  // Frame timestamps and performance.now() share one clock in browsers; keep them together here.
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  );
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    queued.push(callback);
    return queued.length;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {
    queued = [];
  });
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: (entries: Partial<IntersectionObserverEntry>[]) => void) {
        reportVisibility = (target, isIntersecting) => callback([{ target, isIntersecting }]);
      }
      observe(target: Element) {
        observed.add(target);
      }
      unobserve(target: Element) {
        observed.delete(target);
      }
    },
  );
});

afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.reducedMotion;
});

/** Run `count` frames of the shared loop, 60 per second of virtual time. */
function frames(count: number, each?: () => void) {
  for (let index = 0; index < count; index++) {
    const callbacks = queued;
    queued = [];
    now += 1000 / 60;
    act(() => callbacks.forEach((callback) => callback(now)));
    each?.();
  }
}

const strip = (svg: Element) => svg.innerHTML.replace(/id="[^"]*"|url\(#[^)]*\)/g, "");

describe("Wallie frame loop", () => {
  it("moves by writing attributes, without rendering the component again", () => {
    let commits = 0;
    const { container } = render(
      <Profiler id="wallie" onRender={() => (commits += 1)}>
        <Wallie mood="happy" />
      </Profiler>,
    );
    const body = container.querySelector("svg > g")!;
    const lifts = new Set<string | null>();
    frames(120, () => lifts.add(body.getAttribute("transform")));
    expect(lifts.size).toBeGreaterThan(10);
    expect(commits).toBe(1);
  });

  it("stops while off screen and holds the resting pose under reduced motion", async () => {
    const { container } = render(<Wallie mood="working" />);
    const svg = container.querySelector("svg")!;
    const resting = strip(svg);
    frames(30);
    expect(queued).toHaveLength(1);
    reportVisibility(svg, false);
    expect(queued).toHaveLength(0);
    reportVisibility(svg, true);
    frames(30);
    expect(strip(svg)).not.toBe(resting);

    document.documentElement.dataset.reducedMotion = "reduce";
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(queued).toHaveLength(0);
    expect(strip(svg)).toBe(resting);
  });
});

describe("Wallie at rest", () => {
  /** Runs the loop for `seconds` of virtual time; returns how many frames it asked for. */
  function framesIn(seconds: number, each?: () => void) {
    let ran = 0;
    for (let index = 0; index < seconds * 60; index++) {
      if (queued.length) ran += 1;
      frames(1, each);
      vi.advanceTimersByTime(1000 / 60);
    }
    return ran;
  }

  /** Runs whatever is left of a blink; the loop must then be asleep. */
  function finishBlink() {
    for (let index = 0; index < 20 && queued.length; index++) frames(1);
    expect(queued).toHaveLength(0);
  }

  beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
  afterEach(() => void vi.useRealTimers());

  it("sleeps between blinks instead of running every frame", () => {
    const { container } = render(
      <>
        <WallieAvatar motionKey="rest-a" />
        <WallieAvatar motionKey="rest-b" mood="sleeping" />
        <Wallie mood="concerned" />
      </>,
    );
    framesIn(8);
    let writes = 0;
    const setAttribute = vi.spyOn(Element.prototype, "setAttribute").mockImplementation(() => {
      writes += 1;
    });
    // A minute was 3,600 frames; now it is a blink of about 13 frames every 4 to 8 seconds.
    const ran = framesIn(60);
    setAttribute.mockRestore();
    expect(ran).toBeGreaterThan(0);
    expect(ran).toBeLessThan(60 * 60 * 0.08);
    expect(writes).toBeGreaterThan(0);
    expect(container.querySelectorAll("svg")).toHaveLength(3);
  });

  it("keeps moving while a Wallie works, and leaves the resting ones alone", () => {
    const { container } = render(
      <>
        <Wallie mood="working" />
        <WallieAvatar motionKey="rest-c" mood="sleeping" />
      </>,
    );
    framesIn(8);
    const asleep = container.querySelectorAll("svg")[1]!;
    const still = strip(asleep);
    expect(framesIn(5, () => expect(strip(asleep)).toBe(still))).toBe(300);
  });

  it.each([
    [
      "the pointer",
      () => window.dispatchEvent(new MouseEvent("pointermove", { clientX: 600, clientY: 0 })),
    ],
    ["the caret", () => wallieLookAt(600, 0)],
    ["a poke", () => pokeWallie("wake")],
    ["a flashed mood", () => flashWallie("wake", "happy")],
  ])("wakes for %s", (_, wake) => {
    const { container } = render(<WallieAvatar motionKey="wake" />);
    framesIn(8);
    finishBlink();
    const svg = container.querySelector("svg")!;
    const resting = strip(svg);
    wake();
    expect(queued).toHaveLength(1);
    frames(20);
    expect(strip(svg)).not.toBe(resting);
  });

  it("wakes for a new mood and when the tab comes back", () => {
    const { rerender } = render(<WallieAvatar motionKey="mood" />);
    framesIn(8);
    finishBlink();
    rerender(<WallieAvatar motionKey="mood" mood="happy" />);
    expect(framesIn(3)).toBe(180);

    framesIn(8);
    finishBlink();
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(framesIn(20)).toBe(0);
    visibility.mockRestore();
    document.dispatchEvent(new Event("visibilitychange"));
    expect(framesIn(3)).toBe(180);
  });

  it.each([
    ["idle", "working"],
    ["sleeping", "idle"],
    ["sleeping", "working"],
  ] as const)("wakes when a shared simulation passes from %s to %s", (first, next) => {
    const key = `shared-${first}-${next}`;
    const { container } = render(
      <>
        <WallieAvatar motionKey={key} mood={first} />
        <WallieAvatar motionKey={key} mood={next} />
      </>,
    );
    // While both show, the first one sets the mood and the disagreement must not keep it awake.
    framesIn(8);
    finishBlink();
    reportVisibility(container.querySelector("svg")!, false);
    expect(queued).toHaveLength(1);
    expect(framesIn(3)).toBe(180);
  });
});

describe("WallieAvatar", () => {
  it("is decorative unless it has a label", () => {
    const { container, rerender } = render(<WallieAvatar />);
    const wrapper = container.firstElementChild!;
    expect(wrapper.getAttribute("aria-hidden")).toBe("true");
    rerender(<WallieAvatar label="Triage bot" />);
    expect(wrapper.getAttribute("role")).toBe("img");
    expect(wrapper.getAttribute("aria-label")).toBe("Triage bot");
    expect(wrapper.hasAttribute("aria-hidden")).toBe(false);
  });

  it("follows the pointer with its eyes", () => {
    const { container } = render(<WallieAvatar motionKey="follow" />);
    const eye = () => Number(container.querySelector("g[clip-path] > rect")!.getAttribute("x"));
    const before = eye();
    window.dispatchEvent(new MouseEvent("pointermove", { clientX: 600, clientY: 0 }));
    frames(60);
    expect(eye()).toBeGreaterThan(before + 8);
  });

  it("hops when the pointer enters its poke host", () => {
    const { container } = render(
      <div {...WALLIE_POKE_HOST}>
        <span data-testid="label">Triage</span>
        <WallieAvatar motionKey="poke" />
      </div>,
    );
    frames(5);
    const head = container.querySelector("svg > g")!;
    const lift = () => Number(head.getAttribute("transform")!.split(/[ )]/)[1]);
    container
      .querySelector("span[data-testid]")!
      .dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
    let highest = 0;
    frames(20, () => (highest = Math.min(highest, lift())));
    expect(highest).toBeLessThan(-1);
  });

  it("shows a flashed mood for a moment", () => {
    const { container } = render(<WallieAvatar motionKey="flash" group="bot-7" />);
    const closed = () =>
      Number(container.querySelector("g[clip-path] > path")!.getAttribute("opacity"));
    frames(5);
    expect(closed()).toBe(0);
    flashWallie("bot-7", "sleeping", 1500);
    frames(60);
    expect(closed()).toBeGreaterThan(0.5);
    frames(120);
    expect(closed()).toBe(0);
  });
});
