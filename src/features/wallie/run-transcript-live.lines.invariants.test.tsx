// @vitest-environment jsdom

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import type {
  RunTranscriptEntry,
  RunTranscriptPage,
} from "@/features/wallie/run-transcript-contracts";
import { RunTranscriptLive } from "@/features/wallie/run-transcript-live";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/supabase/public-config-provider", () => ({ useSupabasePublicConfig: () => null }));

type Activity =
  | { kind: "text" | "progress"; text: string }
  | { kind: "tool_call"; tool: string; input: string };

function entry(activity: Activity, sequence: number): RunTranscriptEntry {
  const base = {
    id: `event:${sequence}`,
    createdAt: "2026-11-14T00:00:00.000Z",
    sequence,
    causationSequence: null,
    truncated: false,
  };
  return activity.kind === "tool_call"
    ? { ...base, kind: "tool_call", payload: { tool: activity.tool, input: activity.input } }
    : { ...base, kind: activity.kind, payload: { text: activity.text } };
}

function page(entries: RunTranscriptEntry[], hasOlder: boolean): RunTranscriptPage {
  return {
    runId: "run",
    runStatus: "running",
    attemptCount: 1,
    expiredAt: null,
    entries,
    newerCursor: "newer",
    olderCursor: "older",
    hasOlder,
    hasNewer: false,
  };
}

/** The lines a reader sees, top to bottom: heading, sequence number and text. */
const lines = () =>
  within(screen.getByRole("list", { name: "Run activity" }))
    .getAllByRole("listitem")
    .map((line) => ({
      heading: line.querySelector("span")?.textContent,
      sequence: Number(/#(\d+)/.exec(line.querySelectorAll("span")[1]?.textContent ?? "")?.[1]),
      text: line.querySelector("p")?.textContent,
    }));

const show = (initialPage: RunTranscriptPage) =>
  render(
    <RunTranscriptLive
      initialPage={initialPage}
      runId="run"
      trialEndpoint="/trial/transcript"
      workspaceId="workspace"
    />,
  );

const message = fc.stringMatching(/^[A-Za-z][A-Za-z0-9 ]{0,20}$/);
const activity: fc.Arbitrary<Activity> = fc.oneof(
  fc.record({ kind: fc.constantFrom("text" as const, "progress" as const), text: message }),
  fc.record({ kind: fc.constant("tool_call" as const), tool: fc.constant("Bash"), input: message }),
);

describe("run transcript lines", () => {
  // Fix: de91d057 (#173)
  it("stand in the order they were recorded, so no progress line is above an earlier message", async () => {
    await fc.assert(
      fc.asyncProperty(
        // Every transcript holds a message before a progress line, among any other activity.
        fc.tuple(fc.array(activity, { maxLength: 6 }), message, message).chain(([rest, a, b]) =>
          fc.record({
            activities: fc.constant<Activity[]>([
              { kind: "text", text: a },
              ...rest,
              { kind: "progress", text: b },
            ]),
            older: fc.nat(rest.length + 1),
          }),
        ),
        async ({ activities, older }) => {
          const entries = activities.map((item, index) => entry(item, index + 1));
          const olderPage = page(entries.slice(0, older), false);
          vi.stubGlobal("fetch", async () => Response.json(olderPage));
          const view = show(page(entries.slice(older), older > 0));
          try {
            if (older > 0) {
              fireEvent.click(screen.getByRole("button", { name: "Load earlier activity" }));
              await waitFor(() => expect(lines()).toHaveLength(entries.length));
            }
            expect(lines().map((line) => line.sequence)).toEqual(entries.map((e) => e.sequence));
          } finally {
            view.unmount();
            vi.unstubAllGlobals();
          }
        },
      ),
      { numRuns: 25 },
    );
  });

  // Fix: 15ace9ba (#391)
  it("show a tool call's name and input exactly as recorded, with no markup added around either", () => {
    const tool = fc.oneof(
      fc.constantFrom("Bash", "file_edit", "mcp__linear__get_issue"),
      fc.stringMatching(/^[A-Za-z][A-Za-z0-9_]{0,24}$/),
    );
    const input = fc.oneof(
      { weight: 2, arbitrary: fc.string({ minLength: 1, unit: "grapheme" }) },
      // Inputs that hold markup, numbers and line breaks of their own.
      {
        weight: 2,
        arbitrary: fc
          .array(fc.constantFrom("```", "**Tool:**", "\n", '{"limit": 200}', "sed -n 1,80p", " "), {
            minLength: 1,
            maxLength: 6,
          })
          .map((parts) => parts.join("")),
      },
    );
    fc.assert(
      fc.property(fc.array(fc.record({ tool, input }), { minLength: 1, maxLength: 4 }), (calls) => {
        const view = show(
          page(
            calls.map((call, index) => entry({ kind: "tool_call", ...call }, index + 1)),
            false,
          ),
        );
        try {
          expect(lines().map(({ heading, text }) => ({ heading, text }))).toEqual(
            calls.map((call) => ({ heading: `Tool call · ${call.tool}`, text: call.input })),
          );
        } finally {
          view.unmount();
        }
      }),
      { numRuns: 30 },
    );
  });
});
