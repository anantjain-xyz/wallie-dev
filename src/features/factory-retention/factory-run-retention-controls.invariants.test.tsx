// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PortalRootProvider } from "@/components/ui/portal-root";
import { MAX_RUN_RETENTION_DAYS, type RunRetention } from "@/lib/run-exports/contracts";

import { FactoryRunRetentionControls } from "./factory-run-retention-controls";

const FIELDS = {
  contextDays: { content: "Historical context", input: "Historical context retention (days)" },
  evidenceDays: { content: "Validation evidence", input: "Validation evidence retention (days)" },
  transcriptDays: { content: "Transcripts", input: "Transcript retention (days)" },
} satisfies Record<keyof RunRetention, unknown>;
const KEYS = Object.keys(FIELDS) as (keyof RunRetention)[];

const limit = fc.option(
  fc.oneof(fc.integer({ max: 4, min: 1 }), fc.integer({ max: MAX_RUN_RETENTION_DAYS, min: 1 })),
);
const policy = fc.record({ contextDays: limit, evidenceDays: limit, transcriptDays: limit });
const limits: RunRetention = { contextDays: 120, evidenceDays: 90, transcriptDays: null };
/** Days a limit keeps content for; a blank field keeps it forever. */
const kept = (days: number | null) => days ?? Infinity;

// The form is hidden from assistive technology while the confirmation is open.
const input = (key: keyof RunRetention) =>
  screen.getByRole<HTMLInputElement>("spinbutton", { hidden: true, name: FIELDS[key].input });
const shown = () => Object.fromEntries(KEYS.map((key) => [key, input(key).value]));
const asText = (limits: RunRetention) =>
  Object.fromEntries(KEYS.map((key) => [key, String(limits[key] ?? "")]));
const click = (name: string) =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });

/** Opens the form on `saved` and types `next`; `put` answers saves and `reread` later reads. */
async function edit(
  saved: RunRetention,
  next: RunRetention,
  put: () => Promise<Response>,
  reread = saved,
) {
  let reads = 0;
  const writes: unknown[] = [];
  vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
    if (init?.method !== "PUT") return Response.json({ retention: reads++ ? reread : saved });
    writes.push(JSON.parse(init.body as string));
    return put();
  });
  await act(async () => {
    render(
      <PortalRootProvider>
        <FactoryRunRetentionControls
          factoryId="factory"
          factoryName="Payments"
          workspaceId="workspace"
        />
      </PortalRootProvider>,
    );
  });
  for (const key of KEYS) {
    if (next[key] !== saved[key])
      fireEvent.change(input(key), { target: { value: String(next[key] ?? "") } });
  }
  return writes;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

type Reply =
  | { kind: "changed" | "exact" | "lost" | "truncated" | "malformed" }
  | { kind: "other limits"; receipt: RunRetention }
  | { kind: "status"; status: number };
const reply: fc.Arbitrary<Reply> = fc.oneof(
  fc.record({ kind: fc.constantFrom("exact", "changed", "lost", "truncated", "malformed") }),
  fc.record({ kind: fc.constant("other limits" as const), receipt: policy }),
  fc.record({
    kind: fc.constant("status" as const),
    status: fc.constantFrom(401, 403, 404, 409, 429, 500, 503),
  }),
);

async function respond(answer: Reply, submitted: RunRetention) {
  switch (answer.kind) {
    case "lost":
      throw new TypeError("Failed to fetch");
    case "truncated":
      return new Response('{"retention":');
    case "malformed":
      return Response.json({ ok: true });
    case "changed":
      return Response.json({ code: "retention_changed" }, { status: 409 });
    case "status":
      return Response.json({ error: "Refused." }, { status: answer.status });
    case "exact":
      return Response.json({ retention: submitted });
    default:
      return Response.json({ retention: answer.receipt });
  }
}

describe("factory run retention invariants", () => {
  // Fix: 68c67523 (#814)
  it("asks before saving exactly when a limit gets shorter or becomes finite, and names those limits", async () => {
    await fc.assert(
      fc.asyncProperty(policy, policy, fc.boolean(), async (saved, next, confirmed) => {
        const writes = await edit(saved, next, () => respond({ kind: "exact" }, next));
        try {
          const shorter = KEYS.filter((key) => kept(next[key]) < kept(saved[key]));
          await click("Save retention");
          const dialog = screen.queryByRole("alertdialog");
          expect(dialog !== null).toBe(shorter.length > 0);
          if (dialog) {
            expect(writes).toEqual([]);
            expect(
              within(dialog)
                .getAllByRole("rowheader")
                .map((header) => header.textContent)
                .sort(),
            ).toEqual(shorter.map((key) => FIELDS[key].content).sort());
            await click(confirmed ? "Apply retention limits" : "Keep saved limits");
          }
          expect(writes).toEqual(
            dialog && !confirmed
              ? []
              : [{ confirmShortening: dialog !== null, expected: saved, retention: next }],
          );
        } finally {
          cleanup();
        }
      }),
      {
        // Unchanged limits; then one extended and one made indefinite.
        examples: [
          [limits, limits, true],
          [limits, { contextDays: null, evidenceDays: 180, transcriptDays: null }, true],
        ],
        numRuns: 20,
      },
    );
  });

  // Fix: 7781c717 (#926)
  it("reports success only for a receipt equal to the submitted limits, and otherwise keeps the edits, also over limits reloaded after an unconfirmed or refused save", async () => {
    await fc.assert(
      fc.asyncProperty(policy, policy, policy, reply, async (saved, next, reread, answer) => {
        const writes = await edit(saved, next, () => respond(answer, next), reread);
        try {
          await click("Save retention");
          if (screen.queryByRole("alertdialog")) await click("Apply retention limits");
          expect(writes).toEqual([expect.objectContaining({ expected: saved, retention: next })]);
          expect(shown()).toEqual(asText(next));

          const matches =
            answer.kind === "exact" ||
            (answer.kind === "other limits" &&
              KEYS.every((key) => answer.receipt[key] === next[key]));
          const text = document.body.textContent!;
          expect(text.includes("Retention saved for Payments.")).toBe(matches);
          if (matches) return;
          const denied = answer.kind === "status" && [401, 403, 404].includes(answer.status);
          const reload = screen.queryByRole("button", { name: "Reload saved limits" });
          expect(reload === null).toBe(denied);
          if (denied) return;
          expect(text).toContain(
            answer.kind === "changed" ? "Retention limits changed." : "Couldn’t confirm the save.",
          );
          // Nothing can be sent again until the saved limits were read.
          expect(screen.queryByRole("button", { name: "Save retention" })).toBeNull();

          await click("Reload saved limits");
          expect(shown()).toEqual(
            asText({
              contextDays:
                next.contextDays === saved.contextDays ? reread.contextDays : next.contextDays,
              evidenceDays:
                next.evidenceDays === saved.evidenceDays ? reread.evidenceDays : next.evidenceDays,
              transcriptDays:
                next.transcriptDays === saved.transcriptDays
                  ? reread.transcriptDays
                  : next.transcriptDays,
            }),
          );
          expect(writes).toHaveLength(1);
        } finally {
          cleanup();
        }
      }),
      { examples: [[limits, limits, limits, { kind: "malformed" }]], numRuns: 30 },
    );
  });
});
