// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import fc from "fast-check";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import { setUpOverlayDom } from "@/components/ui/overlay-dom.fixtures";
import { OverlayProvider } from "@/components/ui/overlay-provider";

import {
  ContextRegistration,
  ContextRemoveAction,
  ContextSyncAction,
  MemoryNoteEditor,
  MemoryProposalForm,
  MemoryReviewActions,
} from "./content-actions";

const mocks = vi.hoisted(() => ({ push: vi.fn(), pushToast: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => mocks }));
vi.mock("@/components/ui/toast", async (original) => ({
  ...(await original<typeof import("@/components/ui/toast")>()),
  useOptionalToast: () => ({ pushToast: mocks.pushToast }),
}));

const id = (n: number) => `58200000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const scope = { workspaceId: id(1), factoryId: id(2), workspaceSlug: "atlas" };
const [recordId, pendingId, repositoryId, grantId] = [id(3), id(4), id(5), id(6)];
const memory = { id: recordId, current_revision_id: null, pending_revision_id: pendingId };

type Receipt = Record<string, unknown>;
type Action = {
  /** The receipt's key and its fields besides the id. */
  record: "memory" | "source";
  fields: Receipt;
  /** Receipts for the right record that do not show the change happened. */
  incomplete: Receipt[];
  /** The command creates the record, so any id is news. */
  creates?: boolean;
  /** Sent from a confirmation dialog, which has to stay open. */
  dialog?: boolean;
  view: ReactElement;
  send: () => void;
};

const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const confirm = (name: string) => {
  click(name);
  fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name }));
};
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const editor = (
  <MemoryNoteEditor
    body="Use the checklist."
    canEdit
    details={null}
    expiresAt={null}
    listQuery={{}}
    memory={memory}
    note={<p>Use the checklist.</p>}
    scope={scope}
  />
);
const review = (
  <MemoryReviewActions
    approveEffect="it is read."
    listQuery={{}}
    memory={memory}
    rejectEffect="it is never read."
    scope={scope}
  />
);

const actions: Record<string, Action> = {
  "adding a source": {
    creates: true,
    fields: {},
    incomplete: [],
    record: "source",
    send: () => {
      fireEvent.click(
        screen.getByLabelText("Repository and grant", { selector: "[role=combobox]" }),
      );
      fireEvent.click(screen.getByText(/^atlas\/design/, { selector: "[role=option] *" }));
      type("File path in repository", "docs/design.md");
      fireEvent.submit(screen.getByRole("button", { name: "Add source" }).closest("form")!);
    },
    view: (
      <ContextRegistration
        options={[
          {
            grant: null,
            grant_id: grantId,
            grant_version: 1,
            repository_full_name: "atlas/design",
            repository_id: repositoryId,
          },
        ]}
        scope={scope}
      />
    ),
  },
  "syncing a source": {
    fields: { status: "synced" },
    incomplete: [{}, { status: null }],
    record: "source",
    send: () => click("Sync source"),
    view: (
      <ContextSyncAction
        canSync
        currentRevisionId={null}
        placement="page"
        scope={scope}
        sourceId={recordId}
      />
    ),
  },
  "removing a source": {
    dialog: true,
    fields: { status: "deleted" },
    incomplete: [{}, { status: "synced" }],
    record: "source",
    send: () => confirm("Remove source"),
    view: (
      <ContextRemoveAction
        filePath="docs/design.md"
        isPinned={false}
        scope={scope}
        sourceId={recordId}
      />
    ),
  },
  "importing a note": {
    creates: true,
    fields: { pending_revision_id: pendingId },
    incomplete: [{}, { pending_revision_id: null }],
    record: "memory",
    send: () => {
      type("Memory title", "Release checklist");
      click("Import for review");
    },
    view: (
      <MemoryProposalForm artifactId={id(7)} artifactVersion={1} listQuery={{}} scope={scope} />
    ),
  },
  "editing a note": {
    fields: { pending_revision_id: pendingId },
    incomplete: [{}, { pending_revision_id: null }],
    record: "memory",
    send: () => {
      click("Edit note");
      click("Save for review");
    },
    view: editor,
  },
  "forgetting a note": {
    dialog: true,
    fields: {},
    incomplete: [],
    record: "memory",
    send: () => confirm("Forget memory"),
    view: editor,
  },
  "approving a note": {
    fields: {},
    incomplete: [],
    record: "memory",
    send: () => click("Approve revision"),
    view: review,
  },
  "rejecting a note": {
    fields: {},
    incomplete: [],
    record: "memory",
    send: () => click("Reject revision"),
    view: review,
  },
};

/** Answers that do and do not prove the change; `null` stands for a lost response. */
function answersTo({ creates, fields, incomplete, record }: Action) {
  const complete = JSON.stringify({ [record]: { id: recordId, ...fields } });
  const page = fc.constantFrom("", "<h1>Bad gateway</h1>", "null", "[]", '"ok"', "0");
  const wrong = fc.oneof(
    fc.constantFrom<unknown>({}, { [record]: null }, { [record]: fields }, { id: recordId }),
    fc.string().map((text) => ({ [record]: { ...fields, id: `not an id ${text}` } })),
    ...(incomplete.length
      ? [fc.constantFrom(...incomplete).map((rest) => ({ [record]: { id: recordId, ...rest } }))]
      : []),
    ...(creates
      ? []
      : [
          {
            arbitrary: fc
              .uuid({ version: 4 })
              .map((other) => ({ [record]: { ...fields, id: other } })),
            weight: 3,
          },
        ]),
  );
  const unproven = fc.oneof(
    { arbitrary: fc.constant(null), weight: 1 },
    fc.record({
      body: fc.oneof(
        page,
        fc.constant(complete),
        fc.string({ minLength: 1 }).map((error) => JSON.stringify({ error })),
      ),
      status: fc.integer({ max: 599, min: 500 }),
    }),
    fc.record({ body: page, status: fc.constantFrom(200, 400, 409) }),
    {
      arbitrary: fc.record({
        body: wrong.map((value) => JSON.stringify(value)),
        status: fc.constant(200),
      }),
      weight: 2,
    },
  );
  return fc.oneof(
    { arbitrary: unproven.map((answer) => ({ answer, proven: false })), weight: 8 },
    {
      arbitrary: fc.constant({ answer: { body: complete, status: 200 }, proven: true }),
      weight: 1,
    },
  );
}

setUpOverlayDom();

describe("Context and Memory receipts", () => {
  // Fix: 1dc0e119 (#931)
  it.each(Object.keys(actions))(
    "claims success for %s only when the answer names that record's change, and says every lost, failed, unreadable or mismatched answer could not be confirmed",
    async (name) => {
      const action = actions[name]!;
      await fc.assert(
        fc.asyncProperty(answersTo(action), async ({ answer, proven }) => {
          vi.clearAllMocks();
          vi.stubGlobal("fetch", async () => {
            if (!answer) throw new TypeError("Failed to fetch");
            return new Response(answer.body, { status: answer.status });
          });
          try {
            render(<OverlayProvider>{action.view}</OverlayProvider>);
            action.send();
            await act(async () => {});
            const claimed =
              mocks.push.mock.calls.length +
              mocks.pushToast.mock.calls.length +
              screen.queryAllByText(/^Source synced\./).length;
            expect(claimed > 0).toBe(proven);
            expect(screen.queryAllByText(/^Couldn’t confirm /)).toHaveLength(proven ? 0 : 1);
            if (action.dialog)
              expect(screen.queryAllByRole("alertdialog")).toHaveLength(proven ? 0 : 1);
          } finally {
            cleanup();
          }
        }),
        { numRuns: 60 },
      );
    },
    20_000,
  );
});
