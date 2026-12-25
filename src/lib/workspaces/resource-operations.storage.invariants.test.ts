import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createSupabaseAdminClient } from "@/lib/supabase/admin";

import { uploadWorkspaceObject } from "./resource-operations";

const operationId = "11111111-1111-4111-8111-111111111111";
type Phase = "transfer" | "settle";

/** Requests that stay open until their own signal aborts, keyed by upload and phase. */
function stubSupabase(hangsAt: Map<string, Phase>) {
  const open = new Map<string, AbortSignal | null>();
  let settling: string | undefined;
  vi.stubGlobal("fetch", async (request: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(request instanceof Request ? request.url : request);
    if (pathname.endsWith("/begin_workspace_resource_operation")) return Response.json(operationId);
    const signal = init?.signal ?? null;
    const hang = (path: string) =>
      new Promise<Response>((_resolve, reject) => {
        open.set(path, signal);
        signal?.addEventListener("abort", () => reject(signal.reason));
      });
    if (pathname.endsWith("/settle_workspace_resource_operation")) return hang(settling!);
    const path = pathname.split("/session-validation-evidence/")[1]!;
    if (hangsAt.get(path) === "transfer") return hang(path);
    settling = path;
    return Response.json({ Id: path, Key: path });
  });
  return open;
}

describe("workspace object upload cancellation", () => {
  afterEach(() => vi.unstubAllGlobals());

  // Fix: bb1dc9ec (#930)
  it("aborts the open storage or settlement request of exactly the uploads whose signal aborted, in every abort order", async () => {
    const uploads = fc
      .uniqueArray(fc.stringMatching(/^[a-z0-9]{1,8}$/), { minLength: 2, maxLength: 5 })
      .chain((paths) =>
        fc.record({
          aborts: fc.shuffledSubarray(paths, { minLength: 1 }),
          paths: fc.constant(paths),
          phases: fc.array(fc.constantFrom<Phase>("transfer", "settle"), {
            minLength: paths.length,
            maxLength: paths.length,
          }),
          unsignalled: fc.boolean(),
        }),
      );
    await fc.assert(
      fc.asyncProperty(uploads, async ({ aborts, paths, phases, unsignalled }) => {
        const open = stubSupabase(new Map(paths.map((path, index) => [path, phases[index]!])));
        const admin = createSupabaseAdminClient({
          NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "publishable-key",
          NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
          SUPABASE_SECRET_KEY: "secret-key",
        });
        const upload = async (path: string, signal?: AbortSignal) => {
          void uploadWorkspaceObject(admin, {
            bucket: "session-validation-evidence",
            bytes: Buffer.from(path),
            contentType: "text/plain",
            path,
            signal,
            workspaceId: "22222222-2222-4222-8222-222222222222",
          }).catch(() => undefined);
          await vi.waitFor(() => expect(open.has(path)).toBe(true), {
            interval: 0,
            timeout: 10_000,
          });
        };
        const controllers = new Map(paths.map((path) => [path, new AbortController()]));
        for (const path of paths) await upload(path, controllers.get(path)!.signal);
        // An upload without a signal must not inherit one from its neighbours.
        if (unsignalled) await upload("no-signal");

        const aborted = new Set<string>();
        for (const path of ["", ...aborts]) {
          controllers.get(path)?.abort(new Error("attempt cancelled"));
          if (path) aborted.add(path);
          const stopped = [...open].filter(([, signal]) => signal?.aborted).map(([name]) => name);
          expect(new Set(stopped)).toEqual(aborted);
        }
      }),
      { numRuns: 40 },
    );
  });
});
