"use client";

import { useEffect, useId, useRef, useState } from "react";
import { allowsMotion, subscribeToMotionPreference } from "@/components/ui/motion";
import {
  createWallieSim,
  settledWallie,
  setWallieMood,
  stepWallie,
  type WallieGeometry,
  type WallieMood,
  type WallieSim,
  wallieGeometry,
} from "./wallie-rig";

export type { WallieMood } from "./wallie-rig";

const SCREEN = "#12141d";

/** jsdom and very old browsers lack these; Wallie then holds its resting pose. */
function supportsRig() {
  return (
    typeof window.matchMedia === "function" && typeof window.requestAnimationFrame === "function"
  );
}
const EYE = "#e9ecff";
const SPARK_PATH =
  "M0 -10C1.4 -2.8 2.8 -1.4 10 0C2.8 1.4 1.4 2.8 0 10C-1.4 2.8 -2.8 1.4 -10 0C-2.8 -1.4 -1.4 -2.8 0 -10Z";

/**
 * Wallie, animated. Renders the mood's still pose on the server and under reduced motion; in the
 * browser a spring rig takes over while Wallie is on screen and the tab is visible. Decorative:
 * pair it with text that says what the mood means. The body takes `currentColor`.
 */
export function Wallie({
  animate = true,
  className,
  mood = "idle",
}: {
  /** `false` holds the still pose, for always-visible places such as the header. */
  animate?: boolean;
  className?: string;
  mood?: WallieMood;
}) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const svgRef = useRef<SVGSVGElement>(null);
  const simRef = useRef<WallieSim | null>(null);
  const animateRef = useRef(animate);
  const syncRef = useRef<() => void>(() => {});
  const [frame, setFrame] = useState<WallieGeometry | null>(null);

  useEffect(() => {
    animateRef.current = animate;
    syncRef.current();
  }, [animate]);

  useEffect(() => {
    if (simRef.current) setWallieMood(simRef.current, mood);
  }, [mood]);

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg || !supportsRig()) return;
    const sim = (simRef.current ??= createWallieSim(mood));
    let raf = 0;
    let last = 0;
    let onScreen = true;
    const tick = (now: number) => {
      stepWallie(sim, last ? (now - last) / 1000 : 0);
      last = now;
      setFrame(wallieGeometry(sim));
      raf = requestAnimationFrame(tick);
    };
    const sync = () => {
      cancelAnimationFrame(raf);
      last = 0;
      if (
        animateRef.current &&
        onScreen &&
        document.visibilityState === "visible" &&
        allowsMotion()
      ) {
        raf = requestAnimationFrame(tick);
      } else {
        setFrame(null);
      }
    };
    const observer =
      typeof IntersectionObserver === "function"
        ? new IntersectionObserver(([entry]) => {
            onScreen = entry?.isIntersecting ?? true;
            sync();
          })
        : null;
    observer?.observe(svg);
    syncRef.current = sync;
    const unsubscribeMotion = subscribeToMotionPreference(sync);
    document.addEventListener("visibilitychange", sync);
    sync();
    return () => {
      syncRef.current = () => {};
      cancelAnimationFrame(raf);
      observer?.disconnect();
      unsubscribeMotion();
      document.removeEventListener("visibilitychange", sync);
    };
    // The mood effect above retargets a running rig; restarting the loop would reset it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const g = frame ?? settledWallie(mood);
  const [left, right] = g.eyes;
  return (
    <svg
      ref={svgRef}
      aria-hidden="true"
      className={className}
      data-wallie=""
      data-wallie-mood={mood}
      fill="none"
      viewBox="0 -10 400 370"
    >
      <defs>
        <linearGradient id={`${id}-shade`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity="0.22" />
          <stop offset="0.6" stopColor="#fff" stopOpacity="0" />
          <stop offset="1" stopColor="#000" stopOpacity="0.18" />
        </linearGradient>
        <clipPath id={`${id}-screen`}>
          <rect x="-94" y="-56" width="188" height="112" rx="36" />
        </clipPath>
      </defs>
      <ellipse
        cx="200"
        cy="346"
        rx={g.shadowRadius}
        ry="9"
        fill="#13161b"
        opacity={g.shadowOpacity}
      />
      <g transform={`translate(0 ${g.jump})`}>
        <rect
          x="186"
          y={g.neck.lowerY}
          width="28"
          height={g.neck.lowerHeight}
          rx="6"
          fill="currentColor"
        />
        <rect
          x="186"
          y={g.neck.lowerY}
          width="28"
          height={g.neck.lowerHeight}
          rx="6"
          fill="#000"
          opacity="0.4"
        />
        <rect
          x="192"
          y={g.neck.top}
          width="16"
          height={g.neck.upperHeight}
          rx="5"
          fill="currentColor"
        />
        <rect
          x="192"
          y={g.neck.top}
          width="16"
          height={g.neck.upperHeight}
          rx="5"
          fill="#000"
          opacity="0.2"
        />
        <rect {...g.body} rx="26" fill="currentColor" />
        <rect {...g.body} rx="26" fill={`url(#${id}-shade)`} />
        <rect x="166" y={g.panel.y} width="68" height={g.panel.height} rx="9" fill={SCREEN} />
        {g.lights.map((color, index) => (
          <circle key={index} cx={182 + index * 18} cy={g.panel.lightY} r="4.5" fill={color} />
        ))}
        <g transform={g.headTransform}>
          <line
            x1={g.antenna.baseX}
            y1="-58"
            x2={g.antenna.x}
            y2={g.antenna.y}
            stroke="currentColor"
            strokeWidth="5"
            strokeLinecap="round"
          />
          <circle
            cx={g.antenna.x}
            cy={g.antenna.y}
            r={g.antenna.pingRadius}
            stroke="#f97316"
            strokeWidth="3"
            opacity={g.antenna.pingOpacity}
          />
          <circle cx={g.antenna.x} cy={g.antenna.y} r="8" fill={g.antenna.color} />
          <rect
            x={g.ears.leftX}
            y="-24"
            width={g.ears.leftWidth}
            height="48"
            rx="6"
            fill="currentColor"
          />
          <rect
            x={g.ears.rightX}
            y="-24"
            width={g.ears.rightWidth}
            height="48"
            rx="6"
            fill="currentColor"
          />
          <rect x="-100" y="-62" width="200" height="124" rx="42" fill="currentColor" />
          <rect x="-100" y="-62" width="200" height="124" rx="42" fill={`url(#${id}-shade)`} />
          <g transform={`translate(${g.screenShift} 0)`}>
            <rect x="-94" y="-56" width="188" height="112" rx="36" fill={SCREEN} />
            <g clipPath={`url(#${id}-screen)`}>
              {[left, right].map((eye, index) => (
                <g key={index}>
                  <rect
                    x={eye.x}
                    y={eye.y}
                    width={eye.width}
                    height={eye.height}
                    rx={eye.radius}
                    fill={EYE}
                  />
                  <rect
                    x={eye.lidX}
                    y={eye.lidY}
                    width="110"
                    height="90"
                    fill={SCREEN}
                    transform={eye.lidTransform}
                  />
                  <ellipse
                    cx={eye.lowerLidX}
                    cy={eye.lowerLidY}
                    rx={eye.lowerLidRadius}
                    ry="30"
                    fill={SCREEN}
                  />
                  <path
                    d={eye.closedPath}
                    stroke={EYE}
                    strokeWidth="6"
                    strokeLinecap="round"
                    opacity={g.closedOpacity}
                  />
                </g>
              ))}
              <path d={g.mouth.path} stroke={EYE} strokeWidth="5" strokeLinecap="round" />
              <ellipse
                cx={g.mouth.x}
                cy={g.mouth.y}
                rx={g.mouth.openWidth}
                ry={g.mouth.openHeight}
                fill={EYE}
                opacity={g.mouth.openOpacity}
              />
            </g>
          </g>
        </g>
        {g.thinkingDots.map((dot, index) => (
          <circle key={index} {...dot} fill="currentColor" />
        ))}
        {g.sleepZs.map((z, index) => (
          <text
            key={index}
            x={z.x}
            y={z.y}
            fontSize={z.size}
            fontWeight="800"
            fill="currentColor"
            opacity={z.opacity}
          >
            z
          </text>
        ))}
        {g.sparks.map((spark, index) => (
          <path key={index} d={SPARK_PATH} fill="#f5a524" {...spark} />
        ))}
      </g>
    </svg>
  );
}
