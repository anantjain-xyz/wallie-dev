import { createClient } from "@supabase/supabase-js";
import { expect, it, vi } from "vitest";

import type { Database } from "@/lib/supabase/database.types";

import { loadMemoryPage, parseMemoryQuery } from "./content-data";

const id = (n: number) => `58100000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [workspaceId, factoryId, actorId, memoryId, revisionId, decisionId] = [1, 2, 3, 4, 5, 6].map(
  id,
);
const actorUserId = id(8);
const createdAt = "2024-01-02T12:30:00.000123+00:00";

function mockScope(read: (table: string, search: URLSearchParams) => Response) {
  const calls: string[] = [];
  const supabase = createClient<Database>("https://database.example.test", "user-key", {
    global: {
      fetch: async (input) => {
        const url = new URL(input instanceof Request ? input.url : input);
        const table = url.pathname.split("/").at(-1)!;
        calls.push(table);
        if (table.startsWith("factory_memory") || table === "factory_memories") {
          expect(url.searchParams.get("workspace_id")).toBe(`eq.${workspaceId}`);
          expect(url.searchParams.get("factory_id")).toBe(`eq.${factoryId}`);
        }
        return read(table, url.searchParams);
      },
    },
  });
  const scope = {
    workspaceId,
    workspaceSlug: "atlas",
    factory: { id: factoryId, name: "Atlas", status: "active" as const, isDefault: true },
    actorUserId,
    actorMemberId: actorId,
    isOperator: true,
    supabase,
  };
  return { scope, calls };
}

type Row = Record<string, unknown>;

/** `(created_at.lt.T,and(created_at.eq.T,id.lt.I))`: the keyset cursors the loaders send. */
const keysetCursor = /^\(created_at\.lt\.(.+),and\(created_at\.eq\.\1,id\.(lt|gt)\.(.+)\)\)$/;

/**
 * A tiny PostgREST stand-in: eq, in, is.null, not.is.null, imatch, keyset `or`, order,
 * offset and limit. Timestamps in fixtures share one format, so they compare as strings.
 */
function serve(rows: Row[], query: URLSearchParams) {
  let result = rows.filter((row) =>
    [...query].every(([column, rule]) => {
      if (["select", "order", "limit", "offset"].includes(column)) return true;
      if (column === "or") {
        const match = keysetCursor.exec(rule);
        if (!match) throw new Error(`Unsupported filter or=${rule}`);
        const [, createdAt, direction, id] = match;
        const created = String(row.created_at);
        const sameTime = created === createdAt;
        return (
          created < createdAt ||
          (sameTime && (direction === "lt" ? String(row.id) < id : String(row.id) > id))
        );
      }
      const value = row[column];
      if (rule === "is.null") return value === null || value === undefined;
      if (rule === "not.is.null") return value !== null && value !== undefined;
      if (rule.startsWith("eq.")) return String(value) === rule.slice(3);
      if (rule.startsWith("in.(")) return rule.slice(4, -1).split(",").includes(String(value));
      if (rule.startsWith("imatch.")) return new RegExp(rule.slice(7), "i").test(String(value));
      throw new Error(`Unsupported filter ${column}=${rule}`);
    }),
  );
  for (const order of (query.get("order") ?? "").split(",").filter(Boolean).reverse()) {
    const [column, direction] = order.split(".");
    result = [...result].sort((a, b) => {
      const left = String(a[column]);
      const right = String(b[column]);
      return (left < right ? -1 : left > right ? 1 : 0) * (direction === "desc" ? -1 : 1);
    });
  }
  const offset = Number(query.get("offset") ?? 0);
  const total = result.length;
  result = result.slice(
    offset,
    query.has("limit") ? offset + Number(query.get("limit")) : undefined,
  );
  return Response.json(result, {
    headers: { "Content-Range": `${offset}-${offset + result.length - 1}/${total}` },
  });
}

const owned = { workspace_id: workspaceId, factory_id: factoryId };
const day = (n: number) => `2026-11-${String(n).padStart(2, "0")}T09:00:00+00:00`;

function memoryRow(n: number, values: Row = {}): Row {
  return {
    ...owned,
    id: id(100 + n),
    title: `Note ${n}`,
    created_at: day(n),
    source_session_id: id(400),
    source_artifact_id: id(401),
    source_artifact_version: 2,
    current_revision_id: id(200 + n),
    current_approval_id: id(300 + n),
    pending_revision_id: null,
    forgotten_at: null,
    ...values,
  };
}

function revisionRow(n: number, values: Row = {}): Row {
  return {
    ...owned,
    id: id(200 + n),
    expires_at: null,
    factory_memory_revision_bodies: [{ revision_id: id(200 + n) }],
    ...values,
  };
}

function approvalRow(n: number, values: Row = {}): Row {
  return {
    ...owned,
    id: id(300 + n),
    memory_id: id(100 + n),
    revision_id: id(200 + n),
    action: "approved",
    actor_member_id: actorId,
    created_at: day(n),
    ...values,
  };
}

function fakeDatabase(
  tables: Record<string, Row[]>,
  deletionRequestedAt: string | null = null,
  afterServe?: (table: string, query: URLSearchParams) => void,
  fail?: (table: string, query: URLSearchParams) => boolean,
) {
  const requests: { table: string; query: URLSearchParams }[] = [];
  const mock = mockScope((table, query) => {
    requests.push({ table, query });
    if (table === "workspaces") {
      expect(query.get("id")).toBe(`eq.${workspaceId}`);
      return Response.json({ deletion_requested_at: deletionRequestedAt });
    }
    if (table === "factory_memory_revision_bodies") throw new Error("Note text must not load.");
    if (!(table in tables)) throw new Error(`Unexpected query for ${table}`);
    if (fail?.(table, query)) return Response.json({ message: "unavailable" }, { status: 503 });
    const response = serve(tables[table], query);
    afterServe?.(table, query);
    return response;
  });
  return { ...mock, requests };
}

it("loads the review queue and the searched, paged library as separate queries", async () => {
  // Even notes match the search; the cursor sits at note 12.
  const library = Array.from({ length: 20 }, (_, index) =>
    memoryRow(index + 1, {
      title: index % 2 ? `[Build] * (100%) ${index + 1}` : `Build 100 ${index + 1}`,
      current_revision_id: null,
      current_approval_id: null,
    }),
  );
  const cursor = library[11];
  const queue = [3, 4].map((n) =>
    memoryRow(40 + n, {
      title: `Pending ${n}`,
      created_at: day(n),
      current_revision_id: null,
      current_approval_id: null,
      pending_revision_id: id(240 + n),
    }),
  );
  const { scope, requests } = fakeDatabase({
    factory_memories: [...library, ...queue],
    factory_memory_revisions: [],
    factory_memory_review_events: [],
    sessions: [],
    session_artifacts: [],
    workspace_members: [],
  });
  const parsed = parseMemoryQuery({ after: cursor.id, q: "  [Build] * (100%)  " });
  if (!parsed.success) throw parsed.error;
  const { list } = await loadMemoryPage(scope, parsed.data);
  const memories = requests.filter(({ table }) => table === "factory_memories");
  const libraryQuery = memories.find(
    ({ query }) => query.get("pending_revision_id") === "is.null",
  )!;
  expect(libraryQuery.query.get("order")).toBe("created_at.desc,id.desc");
  expect(libraryQuery.query.get("or")).toBe(
    `(created_at.lt.${cursor.created_at},and(created_at.eq.${cursor.created_at},id.lt.${cursor.id}))`,
  );
  expect(libraryQuery.query.get("title")).toBe(String.raw`imatch.\[Build\] \* \(100%\)`);
  expect(libraryQuery.query.get("limit")).toBe("21");
  // Only literal title matches older than the cursor, newest first.
  expect(list?.items.map(({ title }) => title)).toEqual(
    [10, 8, 6, 4, 2].map((n) => `[Build] * (100%) ${n}`),
  );
  expect(list?.nextMemory).toBeUndefined();
  const queueQuery = memories.find(
    ({ query }) => query.get("pending_revision_id") === "not.is.null",
  )!;
  // The queue ignores search and paging: every pending note, oldest first.
  expect(queueQuery.query.get("order")).toBe("created_at.asc,id.asc");
  expect(queueQuery.query.get("limit")).toBe("20");
  expect(queueQuery.query.has("title")).toBe(false);
  expect(queueQuery.query.has("or")).toBe(false);
  expect(list?.queue.map(({ id }) => id)).toEqual([id(143), id(144)]);
  expect(list?.queueTotal).toBe(2);
  expect(list?.readLimit).toBe(8);
});

it("pages the library 20 at a time with a cursor to the next page", async () => {
  const library = Array.from({ length: 21 }, (_, index) =>
    memoryRow(index + 1, { current_revision_id: null, current_approval_id: null }),
  );
  const { scope } = fakeDatabase({
    factory_memories: library,
    factory_memory_revisions: [],
    factory_memory_review_events: [],
    sessions: [],
    session_artifacts: [],
    workspace_members: [],
  });
  const { list } = await loadMemoryPage(scope, {});
  expect(list?.items.map(({ title }) => title)).toEqual(
    Array.from({ length: 20 }, (_, index) => `Note ${21 - index}`),
  );
  expect(list?.nextMemory).toBe(id(102));
});

it("marks exactly the notes a new session reads, using the run's rule and limit", async () => {
  // Notes 1–30: newest first is 30, 29, …; ties on created_at fall back to the lower id.
  const memories = Array.from({ length: 30 }, (_, index) => memoryRow(index + 1));
  memories.push(memoryRow(31, { created_at: day(30) })); // ties with 30, higher id: after it
  const revisions = memories.map((_, index) => revisionRow(index + 1));
  revisions.push(revisionRow(31));
  const approvals = memories.map((_, index) => approvalRow(index + 1));
  approvals.push(approvalRow(31));
  const disqualify: Record<number, () => void> = {
    30: () => Object.assign(revisions[29], { expires_at: day(1) }),
    29: () => Object.assign(revisions[28], { factory_memory_revision_bodies: [] }),
    28: () => Object.assign(approvals[27], { action: "rejected" }),
    27: () => Object.assign(memories[26], { forgotten_at: day(27) }),
    26: () => Object.assign(approvals[25], { revision_id: id(299) }),
  };
  for (const apply of Object.values(disqualify)) apply();
  const { scope, requests } = fakeDatabase({
    factory_memories: memories,
    factory_memory_revisions: revisions,
    factory_memory_review_events: approvals,
    sessions: [{ ...owned, id: id(400), number: 12 }],
    session_artifacts: [
      {
        id: id(401),
        session_id: id(400),
        version: 1,
        stage_slug: "plan",
        workspace_id: workspaceId,
      },
      {
        id: id(401),
        session_id: id(400),
        version: 2,
        stage_slug: "build",
        workspace_id: workspaceId,
      },
    ],
    workspace_members: [
      {
        id: actorId,
        full_name: "Maya Chen",
        is_active: true,
        workspace_id: workspaceId,
        kind: "human",
      },
    ],
  });
  const { list } = await loadMemoryPage(scope, {});
  const read = list!.items.filter((item) => item.read).map(({ title }) => title);
  expect(read).toEqual([
    "Note 31",
    "Note 25",
    "Note 24",
    "Note 23",
    "Note 22",
    "Note 21",
    "Note 20",
    "Note 19",
  ]);
  expect(list?.readCount).toBe(8);
  const batches = requests.filter(
    ({ table, query }) => table === "factory_memories" && query.get("forgotten_at") === "is.null",
  );
  expect(batches[0].query.get("current_revision_id")).toBe("not.is.null");
  expect(batches[0].query.get("order")).toBe("created_at.desc,id.asc");
  expect(batches[0].query.get("limit")).toBe("24");
  // Eight notes qualify in the first batch, so no second batch is read.
  expect(batches).toHaveLength(1);
  const row = list!.items.find(({ title }) => title === "Note 19")!;
  expect(row).toMatchObject({
    sourceSessionNumber: 12,
    sourceStage: "build",
    decision: { action: "approved", actorName: "Maya Chen", createdAt: day(19) },
  });
  expect(list!.items.find(({ title }) => title === "Note 30")).toMatchObject({
    read: false,
    eligibility: "expired",
    expiresAt: day(1),
  });
});

it("keeps reading in batches until the limit is reached or the notes run out", async () => {
  const memories = Array.from({ length: 30 }, (_, index) => memoryRow(index + 1));
  const revisions = memories.map((_, index) =>
    // The newest 24 notes are expired; only the six oldest are read.
    revisionRow(index + 1, index < 6 ? {} : { expires_at: day(1) }),
  );
  const { scope, requests } = fakeDatabase({
    factory_memories: memories,
    factory_memory_revisions: revisions,
    factory_memory_review_events: memories.map((_, index) => approvalRow(index + 1)),
    sessions: [],
    session_artifacts: [],
    workspace_members: [],
  });
  const { list } = await loadMemoryPage(scope, { q: "nothing" });
  expect(list?.readCount).toBe(6);
  const batches = requests.filter(
    ({ table, query }) => table === "factory_memories" && query.get("forgotten_at") === "is.null",
  );
  expect(batches.map(({ query }) => query.get("limit"))).toEqual(["24", "24"]);
  expect(batches.some(({ query }) => query.has("offset"))).toBe(false);
  // The second batch continues after the 24th note scanned (note 7), in the same order.
  expect(batches[0].query.has("or")).toBe(false);
  expect(batches[1].query.get("or")).toBe(
    `(created_at.lt.${day(7)},and(created_at.eq.${day(7)},id.gt.${id(107)}))`,
  );
});

it("counts each read note once when a note is added between batches", async () => {
  const memories = Array.from({ length: 30 }, (_, index) => memoryRow(index + 1));
  // Notes 8 to 30 are expired, so the first batch (notes 30 to 7) reads only note 7.
  const revisions = memories.map((_, index) =>
    revisionRow(index + 1, index < 7 ? {} : { expires_at: day(1) }),
  );
  let added = false;
  const tables = {
    factory_memories: memories,
    factory_memory_revisions: revisions,
    factory_memory_review_events: memories.map((_, index) => approvalRow(index + 1)),
    sessions: [],
    session_artifacts: [],
    workspace_members: [],
  };
  const { scope } = fakeDatabase(tables, null, (table, query) => {
    if (added || table !== "factory_memories" || query.get("forgotten_at") !== "is.null") return;
    // A newer note arrives after the first batch, moving every row down one place.
    added = true;
    memories.push(memoryRow(31, { created_at: "2026-12-01T09:00:00+00:00" }));
    revisions.push(revisionRow(31, { expires_at: day(1) }));
  });
  const { list } = await loadMemoryPage(scope, {});
  // Notes 7 to 1 are read. Paging by offset would have read note 7 twice and reported 8.
  expect(list?.readCount).toBe(7);
  expect(added).toBe(true);
});

it("still loads the queue and library when the read set can't be worked out", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const pendingNote = memoryRow(1, {
    current_revision_id: null,
    current_approval_id: null,
    pending_revision_id: id(201),
  });
  const { scope } = fakeDatabase(
    {
      factory_memories: [pendingNote, memoryRow(2)],
      factory_memory_revisions: [revisionRow(1), revisionRow(2)],
      factory_memory_review_events: [approvalRow(2)],
      sessions: [],
      session_artifacts: [],
      workspace_members: [],
    },
    null,
    undefined,
    (table, query) => table === "factory_memories" && query.get("forgotten_at") === "is.null",
  );
  const { list } = await loadMemoryPage(scope, {});
  expect(list?.queue.map(({ id }) => id)).toEqual([id(101)]);
  expect(list?.items.map(({ id, read }) => [id, read])).toEqual([[id(102), null]]);
  expect(list?.readCount).toBeNull();
  expect(error).toHaveBeenCalledOnce();
  error.mockRestore();
});

it("reads no notes while the workspace is scheduled for deletion", async () => {
  const { scope, requests } = fakeDatabase(
    {
      factory_memories: [memoryRow(1)],
      factory_memory_revisions: [revisionRow(1)],
      factory_memory_review_events: [approvalRow(1)],
      sessions: [],
      session_artifacts: [],
      workspace_members: [],
    },
    day(2),
  );
  const { list } = await loadMemoryPage(scope, {});
  expect(list?.readCount).toBe(0);
  expect(list?.items[0]).toMatchObject({ read: false, eligibility: "workspace-deleting" });
  expect(requests.some(({ query }) => query.get("forgotten_at") === "is.null")).toBe(false);
});

it("reports who imported a pending note and who rejected a rejected one", async () => {
  const pendingNote = memoryRow(1, {
    current_revision_id: null,
    current_approval_id: null,
    pending_revision_id: id(201),
  });
  const rejectedNote = memoryRow(2, { current_revision_id: null, current_approval_id: null });
  const { scope } = fakeDatabase({
    factory_memories: [pendingNote, rejectedNote],
    factory_memory_revisions: [revisionRow(1)],
    factory_memory_review_events: [
      approvalRow(1, { id: id(501), action: "proposed", actor_member_id: id(9) }),
      approvalRow(2, { id: id(502), action: "rejected", created_at: day(3) }),
      approvalRow(2, {
        id: id(503),
        action: "rejected",
        created_at: day(5),
        actor_member_id: id(9),
      }),
    ],
    sessions: [],
    session_artifacts: [],
    workspace_members: [
      {
        id: id(9),
        full_name: "Jordan Lee",
        is_active: true,
        workspace_id: workspaceId,
        kind: "human",
      },
    ],
  });
  const { list } = await loadMemoryPage(scope, {});
  expect(list?.queue[0].decision).toEqual({
    action: "proposed",
    actorName: "Jordan Lee",
    createdAt: day(1),
  });
  expect(list?.items[0]).toMatchObject({
    eligibility: "no-approval",
    decision: { action: "rejected", actorName: "Jordan Lee", createdAt: day(5) },
  });
});

it("loads the exact revision and decision, then batches actor names using the viewer’s workspace", async () => {
  const importerId = id(32);
  const imported = {
    id: id(43),
    revision_id: id(44),
    action: "proposed",
    actor_member_id: importerId,
    created_at: createdAt,
  };
  const actorIds = [actorId, id(30), id(31)];
  const { scope, calls } = mockScope((table, query) => {
    switch (table) {
      case "factory_memories":
        return Response.json([
          {
            id: memoryId,
            current_revision_id: null,
            pending_revision_id: null,
            source_session_id: id(40),
            source_artifact_id: id(41),
            source_artifact_version: 3,
          },
        ]);
      case "factory_memory_revisions":
        expect(query.get("memory_id")).toBe(`eq.${memoryId}`);
        if (!query.has("id")) return Response.json([{ id: id(42) }]);
        expect(query.get("id")).toBe(`eq.${revisionId}`);
        return Response.json([{ id: revisionId }]);
      case "factory_memory_revision_bodies":
        expect(query.get("revision_id")).toBe(`eq.${revisionId}`);
        return Response.json([{ body_md: "The original release checklist." }]);
      case "factory_memory_review_events":
        if (query.has("id")) {
          expect(query.get("id")).toBe(`eq.${decisionId}`);
          expect(query.get("revision_id")).toBe(`eq.${revisionId}`);
          return Response.json([{ id: decisionId, actor_member_id: actorId }]);
        }
        if (query.has("action")) {
          // The importer is loaded on its own: revision 1 is not on this history page.
          expect(query.get("action")).toBe("eq.proposed");
          expect(query.get("memory_id")).toBe(`eq.${memoryId}`);
          expect(query.get("order")).toBe("created_at.asc,id.asc");
          expect(query.get("limit")).toBe("1");
          return Response.json([imported]);
        }
        // Decisions for every revision shown, plus forgetting, not only the selected one.
        expect(query.get("or")).toBe(
          `(revision_id.in.(${id(42)},${revisionId}),revision_id.is.null)`,
        );
        expect(query.get("limit")).toBe("5");
        return Response.json(actorIds.map((actor_member_id) => ({ actor_member_id })));
      case "workspaces":
        return Response.json({ deletion_requested_at: null });
      case "workspace_members":
        expect(query.get("workspace_id")).toBe(`eq.${workspaceId}`);
        expect(query.get("kind")).toBe("eq.human");
        expect(query.get("id")).toBe(`in.(${[...actorIds, importerId].join(",")})`);
        return Response.json([
          { id: importerId, full_name: "Jordan Lee", is_active: true },
          { id: actorId, full_name: "Maya Chen", is_active: true },
          { id: actorIds[1], full_name: "Inactive name", is_active: false },
        ]);
      case "sessions":
        expect(query.get("id")).toBe(`eq.${id(40)}`);
        return Response.json([{ number: 12 }]);
      case "session_artifacts":
        expect(query.get("id")).toBe(`eq.${id(41)}`);
        expect(query.get("version")).toBe("eq.3");
        return Response.json([{ stage_slug: "build" }]);
      default:
        throw new Error(`Unexpected query for ${table}`);
    }
  });
  const { detail, list } = await loadMemoryPage(scope, {
    memory: memoryId,
    revision: revisionId,
    decision: decisionId,
  });
  expect(list).toBeNull();
  expect(detail).toMatchObject({
    revision: { id: revisionId },
    requestedDecision: { id: decisionId },
    body: "The original release checklist.",
    imported,
    actorNames: {
      [actorId]: "Maya Chen",
      [actorIds[1]]: "Former member",
      [importerId]: "Jordan Lee",
    },
    sourceSessionNumber: 12,
    sourceArtifactStage: "build",
    readPlaces: { count: 0, limit: 8, isRead: false, ahead: 0 },
  });
  expect(detail?.actorNames[actorIds[2]]).toBeUndefined();
  expect(calls.filter((table) => table === "workspace_members")).toHaveLength(1);
});

it("still loads a note when only the importer lookup fails", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const { scope } = mockScope((table, query) => {
    switch (table) {
      case "factory_memories":
        return Response.json([
          {
            id: memoryId,
            current_revision_id: null,
            pending_revision_id: null,
            source_session_id: id(40),
            source_artifact_id: id(41),
            source_artifact_version: 3,
          },
        ]);
      case "factory_memory_revisions":
        return Response.json([{ id: revisionId }]);
      case "factory_memory_revision_bodies":
        return Response.json([{ body_md: "The original release checklist." }]);
      case "factory_memory_review_events":
        return query.has("action")
          ? Response.json({ message: "unavailable" }, { status: 503 })
          : Response.json([]);
      case "workspaces":
        return Response.json({ deletion_requested_at: null });
      case "sessions":
        return Response.json([{ number: 12 }]);
      case "session_artifacts":
        return Response.json([{ stage_slug: "build" }]);
      default:
        throw new Error(`Unexpected query for ${table}`);
    }
  });
  const { detail } = await loadMemoryPage(scope, { memory: memoryId, revision: revisionId });
  expect(detail).toMatchObject({
    revision: { id: revisionId },
    body: "The original release checklist.",
    imported: null,
  });
  expect(error).toHaveBeenCalledWith("[factory-memory] could not load who imported the note");
  error.mockRestore();
});
