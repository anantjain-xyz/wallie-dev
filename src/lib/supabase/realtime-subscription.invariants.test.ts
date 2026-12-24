import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import type { Database } from "./database.types";
import { subscribeAuthenticatedChannel } from "./realtime-subscription";

type SessionOutcome = "signed-in" | "signed-out" | "error";

describe("authenticated channel subscription", () => {
  // Fix: d5ba6e1f (#559)
  it("joins each channel only after its current token reached the realtime client, and never once cancelled, in every completion order", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.scheduler(),
        fc.array(
          fc.record({
            cancelled: fc.boolean(),
            session: fc.oneof(
              { weight: 3, arbitrary: fc.constant<SessionOutcome>("signed-in") },
              {
                weight: 1,
                arbitrary: fc.constantFrom<SessionOutcome>("signed-out", "error"),
              },
            ),
            token: fc.string({ minLength: 1 }),
          }),
          { minLength: 1, maxLength: 4 },
        ),
        async (scheduler, channels) => {
          const cancellations: Promise<unknown>[] = [];
          const watched = channels.map(({ cancelled, session, token }) => {
            const state = { cancelled: false, joined: 0, joinedLate: 0, reported: 0, token: "" };
            const joinedAs: string[] = [];
            const client = {
              auth: {
                getSession: () =>
                  scheduler.schedule(
                    Promise.resolve({
                      data: { session: session === "signed-in" ? { access_token: token } : null },
                      error: session === "error" ? new Error("Session unavailable") : null,
                    }),
                  ),
              },
              realtime: {
                setAuth: (value: string) =>
                  scheduler.schedule(Promise.resolve()).then(() => {
                    state.token = value;
                  }),
              },
              removeChannel: () => Promise.resolve("ok"),
            };
            const channel = {
              subscribe: () => {
                if (state.cancelled) state.joinedLate += 1;
                state.joined += 1;
                joinedAs.push(state.token);
              },
            };
            const stop = subscribeAuthenticatedChannel(
              client as unknown as SupabaseClient<Database>,
              channel as unknown as RealtimeChannel,
              () => {
                state.reported += 1;
              },
            );
            if (cancelled) {
              cancellations.push(
                scheduler.schedule(Promise.resolve()).then(() => {
                  state.cancelled = true;
                  stop();
                }),
              );
            }
            return { cancelled, joinedAs, session, state, token };
          });
          await scheduler.waitIdle();
          await Promise.all(cancellations);

          for (const { cancelled, joinedAs, session, state, token } of watched) {
            // A server that sees no token joins the channel as anonymous.
            expect(joinedAs.filter((value) => value !== token)).toEqual([]);
            expect(state.joinedLate, "joined after it was cancelled").toBe(0);
            if (session !== "signed-in") expect(state.joined).toBe(0);
            if (!cancelled) {
              expect(state.joined).toBe(session === "signed-in" ? 1 : 0);
              expect(state.reported).toBe(session === "signed-in" ? 0 : 1);
            }
          }
        },
      ),
    );
  });
});
