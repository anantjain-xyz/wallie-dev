// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { SessionArtifactMetadata } from "@/features/sessions/types";

import { RevisionReviewPanel } from "./revision-review-panel";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

type Run = {
  model_provider: string | null;
  model_name: string | null;
  attempt_count: number | null;
};
type Batch = { actor_label: string | null; created_at: string | null };

/** The panel for `version`, over a server that holds these versions and this feedback. */
function open(
  version: number,
  {
    versions = [],
    run,
    batch,
  }: { versions?: Partial<SessionArtifactMetadata>[]; run?: Run; batch?: Batch },
) {
  cleanup();
  const compared: (string | null)[] = [];
  const row = batch && { id: "batch", artifact_id: "old", artifact_version: 1, ...batch };
  const fullRun = run ? { id: "run", status: "completed", ...run } : null;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const url = new URL(input, "http://localhost");
      if (url.pathname.endsWith("/reviews"))
        return Response.json({ threads: [], nextCursor: null });
      if (url.searchParams.has("batchId"))
        return Response.json({
          batch: { ...row, whole_stage_feedback: "", rendered_feedback_text: "" },
          threads: [],
          initialRun: fullRun,
          outputs: [],
          outputNextCursor: null,
        });
      if (url.pathname.endsWith("/feedback-batches"))
        return Response.json({
          batches: row ? [row] : [],
          nextCursor: null,
          producingRun: fullRun,
          receivedBatchId: null,
        });
      const artifactId = url.searchParams.get("artifactId");
      if (!artifactId) return Response.json({ artifacts: versions });
      compared.push(artifactId);
      return Response.json({ artifact: { id: artifactId, payload: "Before\n" } });
    }),
  );
  render(
    <RevisionReviewPanel
      sessionId="session"
      artifactId="current"
      version={version}
      stageSlug="build"
      source={"After\n"}
    />,
  );
  return compared;
}

describe("revision review metadata", () => {
  const missing = fc.constantFrom(null, "");
  const run = fc.record<Run>({
    model_provider: fc.oneof(missing, fc.constant("codex")),
    model_name: fc.oneof(missing, fc.constant("gpt-5.5")),
    attempt_count: fc.constantFrom(null, 1, 3),
  });
  const batch = fc.record<Batch>({
    actor_label: fc.oneof(missing, fc.constant("Reviewer A")),
    created_at: fc.oneof(
      missing,
      fc.constantFrom("not a date", "2026-13-45T99:00:00Z"),
      fc
        .date({ min: new Date("2020-01-01"), max: new Date("2026-12-01"), noInvalidDate: true })
        .map((date) => date.toISOString().replace("Z", "+00:00")),
    ),
  });
  const parts = (text: string | null) => (text ?? "").split("·").map((part) => part.trim());

  // Fix: 2b8bb49b (#620)
  it("names the run's model, the reviewer and the time, or says that each is unknown, for every missing or invalid value", async () => {
    await fc.assert(
      fc.asyncProperty(run, batch, async (storedRun, storedBatch) => {
        const { model_provider, model_name, attempt_count } = storedRun;
        open(2, { run: storedRun, batch: storedBatch });
        const row = await screen.findByRole("button", { name: /Feedback on version 1/ });
        const time = row.querySelector("span")!;
        fireEvent.click(row);
        await screen.findByRole("region", { name: "Exact submitted feedback" });

        const identities = screen.getAllByText(/attempt (?:\d|unknown)/i);
        const model = [model_provider, model_name].filter(Boolean);
        expect(identities.map(({ textContent }) => parts(textContent))).toEqual(
          Array.from({ length: 2 }, () => [
            ...(model.length ? model : ["Model unavailable"]),
            // Not the stage's attempt: a rejected stage continues in a new job, which counts from 1.
            `Job attempt ${attempt_count ?? "unknown"}`,
          ]),
        );

        const reviewer = storedBatch.actor_label || "Unknown reviewer";
        const heading = row.textContent!.slice(0, -time.textContent!.length || undefined);
        expect(parts(heading)).toEqual(["Feedback on version 1", reviewer]);
        expect(screen.getByText(/^Submitted by/).textContent).toContain(
          `Submitted by ${reviewer}.`,
        );

        const known = !Number.isNaN(Date.parse(storedBatch.created_at ?? ""));
        await waitFor(() =>
          expect(time.textContent).toMatch(known ? /^(?!.*\dT\d).*\d.*$/ : /^Unknown time$/),
        );
      }),
      { numRuns: 25 },
    );
  });
});

describe("default comparison", () => {
  // Fix: bd0903ad (#822)
  it("compares with the one artifact at exactly the previous version, and with none when that version is missing or recorded twice", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 6 }),
        fc.array(fc.integer({ min: 1, max: 7 }), { maxLength: 6 }),
        async (version, others) => {
          const versions = [version, ...others]
            .map((number, index) => ({
              id: index ? `artifact-${index}` : "current",
              version: number,
              createdAt: "2026-11-05T00:00:00.000Z",
              attempt: 1,
              authorLabel: "Agent",
            }))
            .sort((left, right) => right.version - left.version);
          const compared = open(version, { versions });
          await screen.findByText("No submitted feedback.");

          const previous = versions.filter((row) => row.version === version - 1);
          const expected = previous.length === 1 ? [previous[0]!.id] : [];
          const select = screen.getByRole("combobox", { name: `Compare version ${version} with` });
          await (expected.length
            ? screen.findByLabelText("Source changes")
            : screen.findByText(/No exact previous version|No other recorded|Several artifacts/));
          expect({ selected: select.getAttribute("data-value"), compared }).toEqual({
            selected: expected[0] ?? "",
            compared: expected,
          });
        },
      ),
      {
        examples: [
          [5, [3, 2]],
          [3, [2, 2, 1]],
        ],
        numRuns: 25,
      },
    );
  });
});
