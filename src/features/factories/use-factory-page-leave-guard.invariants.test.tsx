// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import fc from "fast-check";
import Link from "next/link";
import { useState, type ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import { BrowserHistory } from "@/components/app-shell/browser-history.fixtures";
import { runWorkspaceGuardedNavigation } from "@/components/app-shell/workspace-navigation-guard";
import { setUpOverlayDom } from "@/components/ui/overlay-dom.fixtures";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import { AgentPromptForm } from "@/features/factory-agents/agent-prompt-form";
import { BenchmarkSuiteRevisionSelect } from "@/features/factory-benchmarks/benchmark-suite-revision-select";
import { SuiteCurationForm } from "@/features/factory-benchmarks/suite-curation-form";
import { TaskCurationEditor } from "@/features/factory-benchmarks/task-curation-editor";
import { MemoryNoteEditor } from "@/features/factory-content/content-actions";
import { ScorerDraftGuard } from "@/features/factory-scorers/scorer-draft-guard";
import { ScorerForm } from "@/features/factory-scorers/scorer-form";
import { profile, verificationData } from "@/features/onboarding/fixtures";
import type { SettingsPageData } from "@/features/settings/data";
import { RepositoryAnalysisSection } from "@/features/settings/repository-analysis-section";
import { WorkspaceAreaNavigation } from "@/features/settings/workspace-area-navigation";
import { factoryScorerPresets } from "@/lib/factory-scorers/presets";

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => window.location.pathname,
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

setUpOverlayDom();

const id = (n: number) => `61300000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const scope = { factoryId: id(2), workspaceId: id(1), workspaceSlug: "acme" };
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

type Editor = {
  view: ReactElement;
  /** Address of the page that shows the editor. */
  page: string;
  /** The label of the text field to edit, and the text it starts with. */
  field: string;
  saved: string;
  /** Typing the saved text again still counts as an edit, until it is saved. */
  editedUntilSaved?: boolean;
  /** Opens the editor, when the page first shows the saved text. */
  open?: string;
  /** Closes the editor without saving. */
  cancel?: string;
  /** The save button, what else a valid save needs, and the reply to it. */
  save: { button: string; prepare?: () => void; reply: object };
};

const definition = factoryScorerPresets.correctness.definition;
const agentRevision = (number: number) => ({
  revision: { agent_id: id(3), id: id(4), revision_number: number },
});
const savedProfile = profile("repo-a", { buildCommand: "pnpm build" });

function RepositoryProfile() {
  const [data, setData] = useState(
    () => ({ ...verificationData() }) as unknown as SettingsPageData,
  );
  return <RepositoryAnalysisSection data={data} setData={setData} setFlashMessage={vi.fn()} />;
}

const editors: Record<string, Editor> = {
  "an agent prompt": {
    field: "Implementation prompt",
    page: `/w/acme/agents/${id(3)}?factory=${id(2)}`,
    save: { button: "Save prompt revision", reply: agentRevision(3) },
    saved: "Saved prompt",
    view: (
      <AgentPromptForm
        {...scope}
        form={{ agentId: id(3), kind: "revise", prompt: "Saved prompt", revision: 2 }}
      />
    ),
  },
  "a new agent": {
    field: "Implementation prompt",
    page: `/w/acme/agents?factory=${id(2)}&new=1`,
    save: {
      button: "Create agent",
      prepare: () =>
        fireEvent.change(screen.getByLabelText("Agent name"), { target: { value: "Reviewer" } }),
      reply: agentRevision(1),
    },
    saved: "",
    view: <AgentPromptForm {...scope} form={{ kind: "create" }} />,
  },
  "a new benchmark suite": {
    field: "Suite name",
    page: `/w/acme/benchmarks?factory=${id(2)}&newSuite=1`,
    save: {
      button: "Save empty suite",
      prepare: () => fireEvent.click(screen.getByLabelText(/^Save without tasks/)),
      reply: { revisionId: id(8), revisionNumber: 1, suiteId: id(6) },
    },
    saved: "",
    view: <SuiteCurationForm {...scope} taskChoices={[]} />,
  },
  "a benchmark task": {
    cancel: "Cancel",
    field: "Acceptance criteria",
    open: "Edit task",
    page: `/w/acme/benchmarks/${id(6)}?factory=${id(2)}&task=${id(4)}`,
    save: {
      button: "Save task revision",
      reply: { revisionId: id(8), revisionNumber: 3, taskId: id(4) },
    },
    saved: "Saved criteria",
    view: (
      <TaskCurationEditor
        {...scope}
        revision={{
          acceptance_criteria: "Saved criteria",
          eligibility_reason: null,
          id: id(5),
          name: "Invoice UI",
          replay_eligibility: "eligible",
          revision_number: 2,
          tags: ["ui"],
          task_id: id(4),
        }}
      />
    ),
  },
  "a scorer rubric": {
    field: "Rubric",
    page: `/w/acme/scorers/${id(3)}?factory=${id(2)}`,
    save: {
      button: "Save revision",
      reply: {
        revision: {
          created_at: "2026-11-19T23:00:00Z",
          definition,
          id: id(4),
          revision_number: 2,
          scorer_id: id(3),
        },
      },
    },
    saved: definition.rubric,
    view: (
      <ScorerDraftGuard factoryId={id(2)}>
        <ScorerForm
          {...scope}
          draft={{ definition, expectedRevisionNumber: 1, kind: "revise", scorerId: id(3) }}
          factoryLabel="Invoices"
        />
      </ScorerDraftGuard>
    ),
  },
  "a memory note": {
    cancel: "Cancel",
    field: "Memory note",
    open: "Edit note",
    page: `/w/acme/memory?factory=${id(2)}&memory=${id(3)}`,
    save: {
      button: "Save for review",
      reply: { memory: { id: id(3), pending_revision_id: id(8) } },
    },
    saved: "Saved note",
    view: (
      <MemoryNoteEditor
        body="Saved note"
        canEdit
        details={null}
        expiresAt="2032-04-15T18:28:37.123456+03:00"
        listQuery={{}}
        memory={{ current_revision_id: id(4), id: id(3), pending_revision_id: null }}
        note={<p>Read-only note</p>}
        scope={scope}
      />
    ),
  },
  "a repository profile": {
    editedUntilSaved: true,
    field: "Build command",
    page: "/w/acme/workspace/integrations",
    save: {
      button: "Save profile",
      reply: { latestSandboxCapabilityCheck: null, profile: savedProfile },
    },
    saved: "pnpm build",
    view: (
      <WorkspaceAreaNavigation>
        <RepositoryProfile />
      </WorkspaceAreaNavigation>
    ),
  },
};

const followed = vi.fn();
/** Every way off the page. `left` tells whether the page let the navigation through. */
const ways = ["Back", "a link to another page", "a workspace shortcut"] as const;
type Way = (typeof ways)[number];

function show({ open, page, view }: Editor) {
  cleanup();
  vi.clearAllMocks();
  window.history.replaceState(null, "", page);
  const entries = ["/w/acme/runs", page].map((path, index) => ({
    key: String(index),
    url: `https://wallie.test${path}`,
  }));
  const history = new BrowserHistory(entries, entries[1]!);
  vi.stubGlobal("navigation", history);
  render(
    <OverlayProvider>
      {/* jsdom cannot navigate, so a link that nothing holds is recorded instead. */}
      <Link
        href="/w/acme/runs"
        onClick={(event) => {
          event.preventDefault();
          followed();
        }}
      >
        Runs
      </Link>
      {view}
    </OverlayProvider>,
  );
  if (open) click(open);
  const leaving = vi.fn();
  return {
    left: () =>
      history.currentEntry !== entries[1] ||
      leaving.mock.calls.length + followed.mock.calls.length + router.push.mock.calls.length > 0,
    take: (way: Way) =>
      act(async () => {
        if (way === "Back") history.traverse(entries[0]!);
        else if (way === "a workspace shortcut") runWorkspaceGuardedNavigation(leaving);
        else fireEvent.click(screen.getByRole("link", { hidden: true, name: "Runs" }));
      }),
  };
}

const type = ({ field }: Editor, value: string) =>
  fireEvent.change(screen.getByRole("textbox", { name: field }), { target: { value } });
const dialogs = () => screen.queryAllByRole("alertdialog");
function unloadIsBlocked() {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

describe.each(Object.entries(editors))("leaving the page of %s", (_name, editor) => {
  it("asks once, in one dialog, exactly while there are unsaved edits, and keeps them until they are discarded", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            discard: fc.boolean(),
            text: fc.constantFrom("First edit", "Second edit", editor.saved),
            // Pressing Back again while the dialog is open must not open another one.
            backAgain: fc.boolean(),
            way: fc.constantFrom(...ways),
          }),
          { maxLength: 4, minLength: 1 },
        ),
        async (steps) => {
          const page = show(editor);
          let dirty = false;
          for (const { backAgain, discard, text, way } of steps) {
            type(editor, text);
            dirty = text !== editor.saved || (dirty && editor.editedUntilSaved === true);
            expect(unloadIsBlocked()).toBe(dirty);
            await page.take(way);
            expect({ dialogs: dialogs().length, left: page.left() }).toEqual({
              dialogs: dirty ? 1 : 0,
              left: !dirty,
            });
            if (!dirty) return;
            if (backAgain) {
              await page.take("Back");
              expect({ dialogs: dialogs().length, left: page.left() }).toEqual({
                dialogs: 1,
                left: false,
              });
            }
            await act(async () => {
              fireEvent.click(
                within(dialogs()[0]!).getByRole("button", {
                  name: discard ? /^Discard/ : "Keep editing",
                }),
              );
            });
            expect({ dialogs: dialogs().length, left: page.left() }).toEqual({
              dialogs: 0,
              left: discard,
            });
            if (discard) return;
            expect(
              screen.getByRole<HTMLInputElement>("textbox", { name: editor.field }).value,
            ).toBe(text);
          }
        },
      ),
      { includeErrorInReport: true, numRuns: 20 },
    );
  });

  it.each(ways)("lets %s through once the edits are saved", async (way) => {
    const page = show(editor);
    type(editor, "First edit");
    editor.save.prepare?.();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(editor.save.reply)),
    );
    await act(async () => click(editor.save.button));
    router.push.mockClear();
    expect(fetch).toHaveBeenCalledOnce();
    expect(unloadIsBlocked()).toBe(false);
    await page.take(way);
    expect({ dialogs: dialogs().length, left: page.left() }).toEqual({ dialogs: 0, left: true });
  });

  it.each(editor.cancel ? ways : [])("lets %s through once the edit is cancelled", async (way) => {
    const page = show(editor);
    type(editor, "First edit");
    click(editor.cancel!);
    expect(unloadIsBlocked()).toBe(false);
    await page.take(way);
    expect({ dialogs: dialogs().length, left: page.left() }).toEqual({ dialogs: 0, left: true });
  });
});

describe("a link on the page that shows the editor", () => {
  const other = { factory: id(9), memory: id(9), new: undefined, preset: "blank", task: id(9) };
  const cases: [string, keyof typeof other][] = [
    ["a new agent", "new"],
    ["a new agent", "factory"],
    ["a benchmark task", "task"],
    ["a memory note", "memory"],
    ["a scorer rubric", "factory"],
    ["a scorer rubric", "preset"],
  ];
  it.each(cases)("asks before %s is replaced through its `%s` parameter", async (name, param) => {
    const saved = editors[name]!;
    const page = param === "preset" ? `${saved.page}&preset=correctness` : saved.page;
    const editor = { ...saved, page };
    show(editor);
    type(editor, "First edit");
    const link = screen.getByRole<HTMLAnchorElement>("link", { name: "Runs" });
    const to = new URL(editor.page, window.location.origin);
    const value = other[param];
    if (value) to.searchParams.set(param, value);
    else to.searchParams.delete(param);
    link.href = to.href;
    fireEvent.click(link);
    expect({ dialogs: dialogs().length, followed: followed.mock.calls.length }).toEqual({
      dialogs: 1,
      followed: 0,
    });
  });

  it.each(["a new benchmark suite", "a benchmark task"])(
    "asks before the suite revision picker replaces %s",
    async (name) => {
      const editor = editors[name]!;
      const options = ["1", "2"].map((value) => ({
        href: `/w/acme/benchmarks/${id(6)}?factory=${id(2)}&revision=${value}`,
        label: `Revision ${value}`,
        value,
      }));
      const picker = <BenchmarkSuiteRevisionSelect options={options} value="2" />;
      const view = (
        <>
          {picker}
          {editor.view}
        </>
      );
      const pick = async () => {
        fireEvent.click(screen.getByRole("combobox", { name: /Suite revision/ }));
        await act(async () => fireEvent.click(screen.getByRole("option", { name: "Revision 1" })));
      };
      show({ ...editor, view });
      type(editor, "First edit");
      await pick();
      expect({ dialogs: dialogs().length, pushes: router.push.mock.calls.length }).toEqual({
        dialogs: 1,
        pushes: 0,
      });
      await act(async () => {
        fireEvent.click(within(dialogs()[0]!).getByRole("button", { name: /^Discard/ }));
      });
      expect(router.push).toHaveBeenCalledExactlyOnceWith(options[0]!.href, { scroll: false });

      show({ ...editor, view });
      await pick();
      expect({ dialogs: dialogs().length, pushes: router.push.mock.calls.length }).toEqual({
        dialogs: 0,
        pushes: 1,
      });
    },
  );

  it.each(Object.entries(editors))(
    "does not ask when the link only moves to a section of the page of %s",
    async (_name, editor) => {
      show(editor);
      type(editor, "First edit");
      const link = screen.getByRole<HTMLAnchorElement>("link", { name: "Runs" });
      link.href = `${editor.page}#section`;
      fireEvent.click(link);
      expect({ dialogs: dialogs().length, followed: followed.mock.calls.length }).toEqual({
        dialogs: 0,
        followed: 1,
      });
    },
  );
});
