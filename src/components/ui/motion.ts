/**
 * Wallie's motion tokens. `globals.css` declares the same values as `--motion-*` custom
 * properties for CSS transitions and keyframes; `motion.test.ts` keeps the two in step.
 *
 * - `instant`: press feedback, colour changes on dense rows.
 * - `fast`: hover states and every exit, so dismissing never feels slower than opening.
 * - `base`: overlay and content entrances.
 * - `slow`: moving indicators and success marks.
 */
export const MOTION_DURATION = {
  instant: 80,
  fast: 120,
  base: 160,
  slow: 240,
} as const;

export const MOTION_EASING = {
  /** Decelerate into place: entrances and state changes. */
  out: "cubic-bezier(0.16, 1, 0.3, 1)",
  /** Accelerate away: exits. */
  in: "cubic-bezier(0.4, 0, 1, 1)",
} as const;

type Spring = { stiffness: number; damping: number };

/**
 * Damped springs shared with Wallie's rig (unit mass). `snappy` settles with a small overshoot
 * and drives the CSS spring easing; `soft` is Wallie's slower, bouncier body motion.
 */
export const MOTION_SPRING = {
  snappy: { stiffness: 260, damping: 22 },
  soft: { stiffness: 120, damping: 11 },
} as const satisfies Record<string, Spring>;

/**
 * Sample a spring's unit step response as a CSS `linear()` easing, plus the time it takes to
 * settle within 0.5% so the easing can be paired with a matching duration.
 */
export function springEasing(spring: Spring, points = 24) {
  const dt = 1 / 1000;
  const positions = [0];
  let x = 0;
  let v = 0;
  let settledFor = 0;
  while (settledFor < 0.05 && positions.length < 5000) {
    v += (spring.stiffness * (1 - x) - spring.damping * v) * dt;
    x += v * dt;
    positions.push(x);
    settledFor = Math.abs(1 - x) < 0.005 && Math.abs(v) < 0.05 ? settledFor + dt : 0;
  }
  const settleMs = Math.round((positions.length - 1 - settledFor * 1000) / 10) * 10;
  const stops: string[] = [];
  for (let index = 0; index <= points; index += 1) {
    const value = index === points ? 1 : (positions[Math.round((settleMs * index) / points)] ?? 1);
    stops.push(String(Math.round(value * 1000) / 1000));
  }
  return { easing: `linear(${stops.join(", ")})`, duration: settleMs };
}

/** Read at the moment of interaction so changing either preference takes effect immediately. */
export function allowsMotion() {
  return (
    document.documentElement.dataset.reducedMotion !== "reduce" &&
    !window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * Call `onChange` whenever either reduced-motion preference changes: the operating system's
 * media query or the app's `data-reduced-motion` override on the root element.
 */
export function subscribeToMotionPreference(onChange: () => void) {
  const query = window.matchMedia("(prefers-reduced-motion: reduce)");
  query.addEventListener("change", onChange);
  const observer =
    typeof MutationObserver === "function" ? new MutationObserver(() => onChange()) : null;
  observer?.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-reduced-motion"],
  });
  return () => {
    query.removeEventListener("change", onChange);
    observer?.disconnect();
  };
}

export function enterContent(element: HTMLElement) {
  if (typeof element.animate !== "function" || !allowsMotion()) return null;
  return element.animate(
    [
      { opacity: 0.65, transform: "translateY(4px)" },
      { opacity: 1, transform: "translateY(0)" },
    ],
    { duration: MOTION_DURATION.base, easing: MOTION_EASING.out },
  );
}
