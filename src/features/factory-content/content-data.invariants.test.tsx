// @vitest-environment jsdom

import { createClient } from "@supabase/supabase-js";
import { cleanup, render, screen, within } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Database } from "@/lib/supabase/database.types";

import { loadMemoryPage } from "./content-data";
import { MemoryPageView } from "./memory-page-view";

vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));

const id = (n: number) => `58100000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [workspaceId, factoryId] = [id(1), id(2)];
const owned = { factory_id: factoryId, workspace_id: workspaceId };
type Row = Record<string, unknown>;

/** What a note went through. Only `approved` notes can be read by new sessions. */
const states = [
  "pending",
  "approved",
  "expired",
  "text missing",
  "approval missing",
  "rejected",
  "forgotten",
] as const;
type Note = { id: string; state: (typeof states)[number]; tick: number; title: string };

// Ticks are microseconds, so many notes share a millisecond and some share the instant.
const at = (tick: number) => `2026-11-02T09:00:00.${String(tick).padStart(6, "0")}+00:00`;

const notes = (weights: Partial<Record<Note["state"], number>>, max: number) =>
  fc
    .array(
      fc.record({
        state: fc.oneof(
          ...states.map((state) => ({
            arbitrary: fc.constant(state),
            weight: weights[state] ?? 1,
          })),
        ),
        tick: fc.integer({ max: 2_500, min: 0 }).map((tick) => tick - (tick % 100)),
        topic: fc.constantFrom("Build", "Review"),
      }),
      { maxLength: max, size: "max" },
    )
    .map((all) =>
      all.map(
        ({ state, tick, topic }, n): Note => ({
          id: id(1_000 + n),
          state,
          tick,
          title: `${topic} note ${n}`,
        }),
      ),
    );

function tablesOf(all: Note[]) {
  const child = (note: Note, kind: "a" | "b") => note.id.replace(/^5810/, `${kind}810`);
  const approved = (state: Note["state"]) =>
    ["approved", "expired", "text missing", "approval missing"].includes(state);
  return {
    factory_memories: all.map((note) => ({
      ...owned,
      created_at: at(note.tick),
      current_approval_id: approved(note.state) ? child(note, "a") : null,
      current_revision_id: approved(note.state) ? child(note, "b") : null,
      forgotten_at: note.state === "forgotten" ? at(0) : null,
      id: note.id,
      pending_revision_id: note.state === "pending" ? child(note, "b") : null,
      source_artifact_id: id(4),
      source_artifact_version: 1,
      source_run_id: id(5),
      source_session_id: id(3),
      title: note.title,
    })),
    factory_memory_review_events: all
      .filter(({ state }) => approved(state) && state !== "approval missing")
      .map((note) => ({
        ...owned,
        action: "approved",
        actor_member_id: id(6),
        created_at: at(note.tick),
        id: child(note, "a"),
        memory_id: note.id,
        revision_id: child(note, "b"),
      })),
    factory_memory_revision_bodies: [],
    factory_memory_revisions: all.map((note) => ({
      ...owned,
      expires_at: note.state === "expired" ? at(0) : null,
      factory_memory_revision_bodies: note.state === "text missing" ? [] : [{}],
      id: child(note, "b"),
      memory_id: note.id,
      revision_number: 1,
    })),
    session_artifacts: [],
    sessions: [],
    workspace_members: [],
  } satisfies Record<string, Row[]>;
}

/** Answers the loaders' PostgREST reads from rows in memory. */
function database(tables: Record<string, Row[]>, deletionRequestedAt: string | null) {
  const matches = (row: Row, column: string, rule: string) => {
    if (["select", "order", "limit"].includes(column)) return true;
    if (column === "or") {
      const cursor = /^\(created_at\.lt\.(.+),and\(created_at\.eq\.\1,id\.(lt|gt)\.(.+)\)\)$/;
      const [, time, side, last] = cursor.exec(rule) ?? [];
      // The history's `or` lists decisions, which these tests do not read.
      if (!time || !last) return true;
      const created = String(row.created_at);
      const after = side === "lt" ? String(row.id) < last : String(row.id) > last;
      return created < time || (created === time && after);
    }
    const value = row[column];
    if (rule === "is.null") return value === null;
    if (rule === "not.is.null") return value !== null;
    const [, operator, operand = ""] = /^(eq|in|imatch)\.([^]*)$/.exec(rule) ?? [];
    if (operator === "eq") return String(value) === operand;
    if (operator === "in") return operand.slice(1, -1).split(",").includes(String(value));
    if (operator === "imatch") return new RegExp(operand, "i").test(String(value));
    throw new Error(`Unsupported filter ${column}=${rule}`);
  };
  return createClient<Database>("https://database.example.test", "user-key", {
    auth: { persistSession: false },
    global: {
      fetch: async (input, init) => {
        const { pathname, searchParams } = new URL(input instanceof Request ? input.url : input);
        const table = pathname.split("/").at(-1)!;
        if (table === "workspaces")
          return Response.json({ deletion_requested_at: deletionRequestedAt });
        if (!(table in tables)) throw new Error(`Unexpected read of ${table}`);
        const keys = (searchParams.get("order") ?? "").split(",").map((key) => key.split("."));
        const found = tables[table]!.filter((row) =>
          [...searchParams].every(([column, rule]) => matches(row, column, rule)),
        ).sort((a, b) => {
          for (const [key, direction] of keys) {
            const [left, right] = [String(a[key!]), String(b[key!])];
            if (left !== right) return left < right === (direction === "desc") ? 1 : -1;
          }
          return 0;
        });
        const rows = found.slice(0, Number(searchParams.get("limit") ?? found.length));
        const single = new Headers(init?.headers).get("accept")?.includes("vnd.pgrst.object");
        return Response.json(single ? (rows[0] ?? null) : rows, {
          headers: { "Content-Range": `0-${Math.max(rows.length - 1, 0)}/${found.length}` },
        });
      },
    },
  });
}

function scopeOf(all: Note[], deletionRequestedAt: string | null = null) {
  return {
    actorMemberId: id(6),
    actorUserId: id(7),
    factory: { id: factoryId, isDefault: true, name: "Atlas", status: "active" as const },
    isOperator: true,
    supabase: database(tablesOf(all), deletionRequestedAt),
    workspaceId,
    workspaceSlug: "atlas",
  };
}

const first = (order: 1 | -1) => (a: Note, b: Note) =>
  order * (a.tick - b.tick) || (a.id < b.id ? -1 : 1);
const oldest = first(1);
const newest = first(-1);

afterEach(cleanup);

describe("Memory page", () => {
  // Fix: d6cfdc0d (#982)
  it("counts every note awaiting review and lists the 20 oldest, whichever library page or search is open", async () => {
    const page = fc.record({ after: fc.option(fc.nat()), q: fc.constantFrom(undefined, "Build") });
    await fc.assert(
      fc.asyncProperty(notes({ pending: 9, rejected: 4 }, 60), page, async (all, { after, q }) => {
        const query = {
          q,
          ...(after !== null && all.length ? { after: all[after % all.length]!.id } : {}),
        };
        const { list } = await loadMemoryPage(scopeOf(all), query);
        const pending = all.filter(({ state }) => state === "pending").sort(oldest);
        expect(list?.queueTotal).toBe(pending.length);
        expect(list?.queue.map(({ id }) => id)).toEqual(pending.slice(0, 20).map(({ id }) => id));
        expect(list?.items.filter((item) => item.pending_revision_id)).toEqual([]);
      }),
      { numRuns: 40 },
    );
  }, 20_000);

  // The rule and the limit of 8 are those of read_factory_memory_context, which runs use.
  const readNow = (all: Note[], deleting: boolean) =>
    deleting
      ? []
      : all
          .filter(({ state }) => state === "approved")
          .sort(newest)
          .slice(0, 8);

  // Fix: d6cfdc0d (#982)
  it("marks a listed note as read by new sessions exactly when it is one of the 8 newest that runs can read", async () => {
    await fc.assert(
      fc.asyncProperty(
        notes({ approved: 8, pending: 1 }, 40),
        fc.oneof({ arbitrary: fc.constant(false), weight: 7 }, fc.constant(true)),
        async (all, deleting) => {
          const scope = scopeOf(all, deleting ? at(0) : null);
          const read = readNow(all, deleting).map(({ title }) => title);
          const marked: string[] = [];
          let after: string | undefined;
          do {
            const data = await loadMemoryPage(scope, { after });
            try {
              render(<MemoryPageView data={data} query={{ after }} scope={scope} />);
              const group = screen.queryByRole("region", { name: /^Read by new sessions/ });
              if (group) {
                expect(group.getAttribute("aria-label")).toBe(
                  `Read by new sessions · ${read.length} of 8`,
                );
                marked.push(
                  ...within(group)
                    .getAllByRole("link")
                    .map((row) => row.textContent ?? ""),
                );
              }
            } finally {
              cleanup();
            }
            after = data.list?.nextMemory;
          } while (after);
          expect(marked.sort()).toEqual(read.sort());
        },
      ),
      { numRuns: 30 },
    );
  }, 20_000);

  // Fix: d6cfdc0d (#982)
  it("says on a note's own page whether it is one of the 8 newest that runs can read, and how many come before it", async () => {
    await fc.assert(
      fc.asyncProperty(
        notes({ approved: 12 }, 30).filter((all) => all.length > 0),
        fc.nat(),
        async (all, pick) => {
          const note = all[pick % all.length]!;
          const scope = scopeOf(all);
          const query = { memory: note.id };
          const data = await loadMemoryPage(scope, query);
          const read = readNow(all, false);
          expect(data.detail?.readPlaces ?? null).toEqual(
            note.state === "forgotten"
              ? null
              : {
                  ahead: read.filter((other) => newest(other, note) < 0 && other.id !== note.id)
                    .length,
                  count: read.length,
                  isRead: read.includes(note),
                  limit: 8,
                },
          );
          try {
            render(<MemoryPageView data={data} query={query} scope={scope} />);
            const fact = screen.queryByText("New sessions", { selector: "dt" });
            const unread = ["pending", "rejected"].includes(note.state)
              ? "Not read until approved"
              : "Not read";
            expect(fact?.nextElementSibling?.textContent).toBe(
              note.state === "forgotten" ? undefined : read.includes(note) ? "Read now" : unread,
            );
          } finally {
            cleanup();
          }
        },
      ),
      { numRuns: 60 },
    );
  }, 20_000);
});
