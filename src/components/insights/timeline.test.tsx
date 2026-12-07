// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { placeAxisLabels, timeAxisTicks, Timeline } from "./timeline";

afterEach(cleanup);

const start = Date.UTC(2026, 0, 2, 13, 2);
const minute = 60_000;

describe("timeAxisTicks", () => {
  it("picks round UTC times with at most six ticks", () => {
    expect(timeAxisTicks(start, start + 58 * minute).map((tick) => tick.label)).toEqual([
      "13:10",
      "13:20",
      "13:30",
      "13:40",
      "13:50",
      "14:00",
    ]);
    expect(timeAxisTicks(start, start + 4 * 60 * minute).map((tick) => tick.label)).toEqual([
      "14:00",
      "15:00",
      "16:00",
      "17:00",
    ]);
  });

  it("labels day-sized intervals with dates", () => {
    const day = 86_400_000;
    expect(
      timeAxisTicks(Date.UTC(2026, 0, 1), Date.UTC(2026, 0, 1) + 4 * day).map((tick) => tick.label),
    ).toEqual(["1 Jan", "2 Jan", "3 Jan", "4 Jan", "5 Jan"]);
  });

  it("never returns more than max ticks, even when both ends are round", () => {
    const hour = Date.UTC(2026, 0, 2, 13);
    expect(timeAxisTicks(hour, hour + 60 * minute).map((tick) => tick.label)).toEqual([
      "13:00",
      "13:15",
      "13:30",
      "13:45",
      "14:00",
    ]);
    const day = 86_400_000;
    for (const days of [40, 90, 400]) {
      expect(timeAxisTicks(hour, hour + days * day).length).toBeLessThanOrEqual(6);
      expect(timeAxisTicks(hour, hour + days * day, 3).length).toBeLessThanOrEqual(3);
    }
  });

  it("uses UTC quarter hours for a rolling hour capped at five ticks", () => {
    for (let offset = 0; offset < 60; offset += 1) {
      const from = Date.UTC(2026, 11, 7, 17, offset);
      const ticks = timeAxisTicks(from, from + 60 * minute, 5);
      expect(ticks).toHaveLength(offset % 15 === 0 ? 5 : 4);
      expect(ticks.map(({ at }) => Number(at) % (15 * minute))).toEqual(ticks.map(() => 0));
      expect(Number(ticks[1]?.at) - Number(ticks[0]?.at)).toBe(15 * minute);
    }
  });

  it("returns nothing for an empty or reversed range", () => {
    expect(timeAxisTicks(start, start)).toEqual([]);
  });
});

describe("placeAxisLabels", () => {
  it("keeps markers and drops round ticks that would collide with them", () => {
    const placed = placeAxisLabels(
      [
        { at: 0, label: "13:10", position: 0.1 },
        { at: 0, label: "13:40", position: 0.6 },
        { at: 0, label: "14:00", position: 1 },
      ],
      [{ at: 0, label: "13:06 started", position: 0.07 }],
    );
    expect(placed.map((tick) => [tick.label, tick.align, tick.minor])).toEqual([
      ["13:06 started", "start", false],
      ["13:40", "center", true],
      ["14:00", "end", true],
    ]);
  });

  it("prefers alternate ticks on narrow tracks and restores the others as space allows", () => {
    const ticks = [0, 0.25, 0.5, 0.75, 1].map((position) => ({
      at: start,
      label: "13:00",
      position,
    }));
    const placed = placeAxisLabels(ticks, []);
    expect(placed.map(({ align, hideClass }) => [align, hideClass])).toEqual([
      ["start", undefined],
      ["center", "@max-[280px]:hidden"],
      ["center", "@max-[160px]:hidden"],
      ["center", "@max-[280px]:hidden"],
      ["end", undefined],
    ]);
  });

  it("keeps visible labels on the track with clearance at every width bucket", () => {
    const widths = [120, 160, 200, 240, 280, 320, 360, 420, 480, 560, 640];
    // All quarter-hour offsets plus the reported collision with default ten-minute ticks.
    const cases = [...Array.from({ length: 60 }, (_, i) => [i, 5] as const), [36, 6] as const];
    for (const [offset, max] of cases) {
      const from = Date.UTC(2026, 11, 7, 17, offset);
      const to = from + 60 * minute;
      const axis = placeAxisLabels(
        timeAxisTicks(from, to, max).map((tick) => ({
          ...tick,
          position: (Number(tick.at) - from) / (to - from),
        })),
        [{ at: to, label: "18:36 now", position: 1 }],
      );
      for (const width of widths.flatMap((width) => [width, width + 0.01])) {
        let rightEdge = -14;
        for (const tick of axis) {
          const threshold = Number(tick.hideClass?.match(/\d+/)?.[0] ?? 0);
          if (width < threshold) continue;
          const size = tick.label.length * 7;
          const anchor = tick.position * width;
          const left =
            anchor - (tick.align === "end" ? size : tick.align === "center" ? size / 2 : 0);
          expect(left).toBeGreaterThanOrEqual(rightEdge + 14 - 1e-8);
          rightEdge = left + size;
          expect(rightEdge).toBeLessThanOrEqual(width + 1e-8);
        }
      }
    }
  });

  it("puts markers at the same time on separate rows and keeps both", () => {
    const placed = placeAxisLabels(
      [{ at: 0, label: "13:10", position: 0.1 }],
      [
        { at: 0, label: "Deploy started", position: 0.3 },
        { at: 0, label: "Review opened", position: 0.3 },
      ],
    );
    expect(placed.map((tick) => [tick.label, tick.row])).toEqual([
      ["13:10", 0],
      ["Deploy started", 0],
      ["Review opened", 1],
    ]);
  });
});

describe("Timeline", () => {
  it("lists lanes with their spans in words and their values", () => {
    render(
      <Timeline
        end={start + 58 * minute}
        label="Timeline of this attempt"
        lanes={[
          {
            key: "queued",
            label: "Queued",
            spans: [{ end: start + 4 * minute, label: "Queued", start, tone: "idle" }],
            value: "4m 00s",
          },
          {
            key: "working",
            label: "Agent working",
            spans: [{ label: "Agent working", start: start + 4 * minute }],
            value: "54m",
          },
          { key: "validation", label: "Validation", value: "not reached" },
        ]}
        start={start}
      />,
    );
    const group = screen.getByRole("group", { name: "Timeline of this attempt" });
    const lanes = within(group).getAllByRole("listitem");
    // The axis row is aria-hidden, so only the three lanes are list items.
    expect(lanes).toHaveLength(3);
    expect(lanes[0]).toHaveTextContent("QueuedQueued: 13:02:00 to 13:06:00 UTC4m 00s");
    expect(lanes[1]).toHaveTextContent("Agent working: 13:06:00 to now UTC");
    expect(lanes[2]).toHaveTextContent("Validationnot reached");
  });

  it("links lane labels without a resting underline", () => {
    render(
      <Timeline
        end={start + 10 * minute}
        label="Runs in flight"
        lanes={[
          {
            href: "/w/acme/sessions/1",
            key: "run",
            label: "Run",
            sublabel: "#82 · Build · attempt 1 · OpenCode",
            value: "1m",
          },
        ]}
        start={start}
      />,
    );
    const link = screen.getByRole("link", { name: "Run" });
    expect(link).toHaveAttribute("href", "/w/acme/sessions/1");
    expect(link.className).not.toMatch(/\bunderline\b/);
    expect(link).toHaveClass("hover:text-accent");
    expect(link).toHaveClass("block", "truncate");
    expect(link).toHaveAttribute("title", "Run");
    expect(link.nextElementSibling).toHaveClass("block", "truncate", "text-xs", "text-muted");
  });

  it("positions spans as shares of the axis", () => {
    const { container } = render(
      <Timeline
        end={start + 100 * minute}
        label="Runs in flight"
        lanes={[
          {
            key: "a",
            label: "Run",
            spans: [{ end: start + 75 * minute, label: "Working", start: start + 25 * minute }],
          },
        ]}
        start={start}
      />,
    );
    expect(container.querySelector("i")).toHaveStyle({ left: "25%", width: "50%" });
  });

  it("renders a density lane", () => {
    render(
      <Timeline
        end={start + 10 * minute}
        label="Attempt"
        lanes={[
          {
            heat: [
              { label: "13:02", value: 3 },
              { label: "13:07", value: 6 },
            ],
            key: "events",
            label: "Events per 5 min",
            value: "9 events",
          },
        ]}
        start={start}
      />,
    );
    expect(
      screen.getByRole("img", { name: /Events per 5 min: 2 cells, highest 6 on 13:07/ }),
    ).toBeInTheDocument();
  });

  it("runs a span with a null end to the axis end, as in-flight runs report it", () => {
    const { container } = render(
      <Timeline
        end={start + 100 * minute}
        label="Runs in flight"
        lanes={[
          {
            key: "a",
            label: "Run",
            spans: [{ end: null, label: "Working", start: start + 25 * minute }],
          },
        ]}
        start={start}
      />,
    );
    const span = container.querySelector("i");
    expect(span).toHaveStyle({ left: "25%", width: "75%" });
    expect(span).toHaveTextContent("Working: 13:27:00 to now UTC");
  });

  it("drops spans wholly outside the window and clips ones that cross it", () => {
    const { container } = render(
      <Timeline
        end={start + 100 * minute}
        label="Runs in flight"
        lanes={[
          {
            key: "a",
            label: "Run",
            spans: [
              { end: start - 10 * minute, label: "Before", start: start - 20 * minute },
              { end: start + 120 * minute, label: "After", start: start + 110 * minute },
              { end: start + 50 * minute, label: "Crossing", start: start - 50 * minute },
              { end: start + 30 * minute, label: "Instant", start: start + 30 * minute },
            ],
          },
        ]}
        start={start}
      />,
    );
    const spans = container.querySelectorAll("i");
    expect([...spans].map((span) => span.getAttribute("title")?.split(":")[0])).toEqual([
      "Crossing",
      "Instant",
    ]);
    expect(spans[0]).toHaveStyle({ left: "0%", width: "50%" });
  });

  it("lists markers in words for screen readers and stacks simultaneous ones", () => {
    const { container } = render(
      <Timeline
        end={start + 60 * minute}
        label="Attempt"
        lanes={[]}
        markers={[
          { at: start + 30 * minute, label: "Release #9" },
          { at: start + 30 * minute, label: "Review opened" },
        ]}
        start={start}
        ticks={[]}
      />,
    );
    const list = screen.getByRole("list", { name: "Marked times on Attempt" });
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["Release #9, 2 Jan, 13:32 UTC", "Review opened, 2 Jan, 13:32 UTC"]);
    const labels = container.querySelectorAll<HTMLElement>('[aria-hidden="true"] .type-annotation');
    expect([...labels].map((label) => label.style.top)).toEqual(["0px", "20px"]);
  });

  it("draws a ruler and applies the same width queries to ticks and their guides", () => {
    const hour = Date.UTC(2026, 0, 2, 13);
    const { container } = render(
      <Timeline
        end={hour + 60 * minute}
        label="Runs in flight"
        lanes={[{ key: "run", label: "Run" }]}
        markers={[{ at: hour + 60 * minute, label: "14:00 now" }]}
        start={hour}
      />,
    );
    const marker = screen.getByText("14:00 now");
    expect(marker).toHaveClass("font-medium", "text-foreground");
    expect(marker.parentElement?.parentElement).toHaveClass("@container", "border-b");
    const tick = screen.getByText("13:30");
    const anchor = tick.parentElement!;
    expect(anchor).toHaveStyle({ left: "50%" });
    expect(anchor.lastElementChild).toHaveClass("top-full", "h-1.5", "w-px");
    expect(tick).toHaveClass("text-muted");
    const query = [...anchor.classList].find((name) => name.startsWith("@max-"));
    expect(query).toBeDefined();
    const guide = container.querySelector(
      '[aria-hidden="true"].pointer-events-none[style="left: 50%;"]',
    );
    expect(guide).toHaveClass(query!);
  });

  it("says why when the axis cannot be drawn", () => {
    render(<Timeline end={null} label="Attempt" lanes={[]} start={start} />);
    expect(screen.getByText(/Timeline unavailable/)).toBeInTheDocument();
  });
});
