import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import type { Database } from "@/lib/supabase/database.types";

const mocked = vi.hoisted(() => ({ upload: vi.fn() }));
vi.mock("@/lib/workspaces/resource-operations", () => ({ uploadWorkspaceObject: mocked.upload }));
vi.mock("@/features/github/sandbox-token", () => ({ mintSandboxRepositoryToken: vi.fn() }));

import { prepareSourceDelivery, SourcePreservationError } from "./source-delivery";

type Recorded = { data: boolean | null; error: { code?: string; message: string } | null };

/** Runs one preparation; `events` lists the durability report among the storage and database steps. */
async function prepare(input: {
  bytes: Uint8Array;
  upload: "stored" | "refused" | "throws";
  recorded: Recorded | "throws";
  abortDuring?: "upload" | "record";
}) {
  const events: string[] = [];
  const controller = new AbortController();
  mocked.upload.mockImplementation(async () => {
    events.push(`upload ${input.upload}`);
    if (input.abortDuring === "upload") controller.abort(new Error("Attempt ended"));
    if (input.upload === "throws") throw new Error("Storage unavailable");
    return { error: input.upload === "refused" ? { message: "Refused" } : null };
  });
  const admin = {
    rpc: () => {
      const respond = async () => {
        if (input.abortDuring === "record") controller.abort(new Error("Attempt ended"));
        if (input.recorded === "throws") throw new Error("Connection reset");
        events.push(input.recorded.data === true ? "recorded" : "not recorded");
        return input.recorded;
      };
      return { abortSignal: respond };
    },
  } as unknown as SupabaseClient<Database>;
  const bytes = Buffer.from(input.bytes);
  const result = await prepareSourceDelivery({
    admin,
    baseBranch: "main",
    checkpoint: {
      kind: "bundle",
      baseSha: "a".repeat(40),
      headSha: "b".repeat(40),
      bytes,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    },
    onDurable: () => events.push("durable"),
    publication: { artifactMarkdown: "Done", expectedArtifactVersion: 0 },
    repositoryId: "repository",
    runId: "run",
    signal: controller.signal,
    workspaceId: "workspace",
  }).then(
    (prepared) => ({ prepared }),
    (error: unknown) => ({ error }),
  );
  return { events, result };
}

const bytes = fc.uint8Array({ minLength: 1, maxLength: 64 });
const upload = fc.constantFrom("stored", "refused", "throws");

describe("a prepared source bundle", () => {
  // Fix: bb1dc9ec (#930)
  it("is reported durable exactly when its database record was confirmed, and a refused record says the sandbox is retained", async () => {
    const recorded = fc.oneof(
      fc.constant<Recorded>({ data: true, error: null }),
      fc.constant<Recorded>({ data: false, error: null }),
      fc.constant<Recorded>({ data: null, error: null }),
      fc.constant("throws" as const),
      fc
        .record({ code: fc.constantFrom("40001", "55000", "PGRST202"), message: fc.string() })
        .map((error): Recorded => ({ data: null, error })),
    );
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          bytes,
          upload,
          recorded,
          abortDuring: fc.option(fc.constantFrom("upload", "record"), { nil: undefined, freq: 2 }),
        }),
        async (attempt) => {
          const { events, result } = await prepare(attempt);
          const confirmed = events.indexOf("recorded");
          const durable = events.flatMap((event, index) => (event === "durable" ? [index] : []));
          expect(durable).toEqual(confirmed < 0 ? [] : [confirmed + 1]);
          if ("error" in result && result.error instanceof SourcePreservationError) {
            expect(result.error.message).toContain("The sandbox is retained");
            expect(result.error.message).not.toContain("durable checkpoint");
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  // Fix: bc3d6577 (#985)
  it("whose record is refused fails with the prepare stage and the database code, never the database's own text", async () => {
    const code = fc.oneof(fc.stringMatching(/^[0-9A-Z]{5}$/), fc.stringMatching(/^PGRST[0-9]{3}$/));
    await fc.assert(
      fc.asyncProperty(
        bytes,
        upload,
        code,
        fc.stringMatching(/^[a-z]{8}[0-9]{8}$/),
        async (source, stored, sqlstate, secret) => {
          const { result } = await prepare({
            bytes: source,
            upload: stored,
            recorded: { data: null, error: { code: sqlstate, message: `payload ${secret}` } },
          });
          const error = "error" in result ? result.error : undefined;
          expect(error).toBeInstanceOf(SourcePreservationError);
          const { message } = error as SourcePreservationError;
          expect(message).toContain(` Diagnostic: stage=prepare failure=record error=${sqlstate}.`);
          expect(message).not.toContain(secret);
        },
      ),
      { numRuns: 100 },
    );
  });
});
