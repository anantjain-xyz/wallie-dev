// @vitest-environment jsdom
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import fc from "fast-check";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createClassStyler, lengthInRem } from "@/components/ui/compiled-classes.fixtures";
import { setUpOverlayDom } from "@/components/ui/overlay-dom.fixtures";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import {
  SessionAttachmentsChangedError,
  SessionCreationRejectedError,
  SessionOptionsChangedError,
  type CreateSessionInput,
  type CreateSessionResult,
  type ScopedSessionRepositoryOptionsResult,
  type SessionCreationFactory,
} from "@/features/sessions/client";
import {
  CreateSessionDialog,
  type SessionCreationScope,
} from "@/features/sessions/create-session-dialog";
import type { SessionCreationPreview } from "@/features/sessions/pending-session-creation";
import {
  invalidateSessionRepositoryCache,
  loadSessionRepositories,
  resetSessionRepositoryCacheForTests,
} from "@/features/sessions/session-repository-cache";
import type { SessionAttachmentUploadResponse } from "@/lib/storage/contracts";

const server = vi.hoisted(() => ({
  createSessionFromClient: vi.fn<(input: CreateSessionInput) => Promise<CreateSessionResult>>(),
  deletePendingSessionAttachmentFromClient:
    vi.fn<(input: { attachmentId: string; workspaceId: string }) => Promise<void>>(),
  loadSessionCreationFactoriesFromClient: vi.fn<() => Promise<SessionCreationFactory[]>>(),
  loadSessionRepositoryOptionsFromClient:
    vi.fn<() => Promise<ScopedSessionRepositoryOptionsResult>>(),
  uploadSessionAttachmentFromClient:
    vi.fn<(input: { file: File }) => Promise<SessionAttachmentUploadResponse>>(),
}));
const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }));
vi.mock("@/features/sessions/client", async (importActual) => ({
  ...(await importActual<typeof import("@/features/sessions/client")>()),
  ...server,
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/w/acme/sessions",
  useRouter: () => router,
}));

setUpOverlayDom();
let published: { activationId: string; label: string; workflowId: string }[] = [];
beforeAll(() => {
  Object.assign(URL, { createObjectURL: () => "blob:image", revokeObjectURL: () => undefined });
});
beforeEach(() => {
  vi.stubGlobal("fetch", () =>
    Promise.resolve(Response.json({ definitionDigest: digest, options: published })),
  );
});

const digest = "d".repeat(64);
const uuid = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
const factory = { id: uuid(1), name: "Default factory" };
const otherFactory = { id: uuid(2), name: "Other factory" };
const userId = "user-1";
const workspaceId = "workspace-1";
const cacheKey = { factoryId: factory.id, userId, workspaceId };

type Options = ScopedSessionRepositoryOptionsResult;
type Shape = Partial<Options> & { repositories?: number; stages?: number };
function sessionOptions({ repositories = 2, stages = 2, ...rest }: Shape = {}): Options {
  return {
    defaultGithubRepositoryId: "repo-1",
    factoryId: factory.id,
    linearIssueLinking: true,
    pipelineId: "pipeline",
    repositoryOptions: Array.from({ length: repositories }, (_, index) => ({
      fullName: `acme/app-${index + 1}`,
      id: `repo-${index + 1}`,
    })),
    stageOptions: Array.from({ length: stages }, (_, index) => ({
      description: "",
      id: uuid(100 + index),
      name: ["Plan", "Build", "Ship"][index],
      position: index + 1,
      slug: ["plan", "build", "ship"][index],
    })),
    ...rest,
  };
}

type HostProps = {
  preview?: boolean;
  scope?: SessionCreationScope;
  userId?: string;
  workspaceId?: string;
};
function Host({ preview = false, scope, ...identity }: HostProps) {
  const [open, setOpen] = useState(true);
  const [pending, setPending] = useState<SessionCreationPreview | null>(null);
  return (
    <OverlayProvider>
      <button data-testid="reopen" onClick={() => setOpen(true)} type="button" />
      {pending?.content}
      <CreateSessionDialog
        creationScope={scope ?? { factory, kind: "pinned" }}
        onClose={() => setOpen(false)}
        onPreviewChange={preview ? setPending : undefined}
        onReopen={() => setOpen(true)}
        open={open}
        userId={identity.userId ?? userId}
        workspaceId={identity.workspaceId ?? workspaceId}
        workspaceSlug="acme"
      />
    </OverlayProvider>
  );
}

const settle = () => act(async () => void (await new Promise(setImmediate)));

async function start(options: Options, props: HostProps = {}) {
  cleanup();
  resetSessionRepositoryCacheForTests();
  for (const mock of Object.values(server)) mock.mockReset();
  server.createSessionFromClient.mockReturnValue(new Promise(() => undefined));
  server.deletePendingSessionAttachmentFromClient.mockResolvedValue(undefined);
  server.loadSessionCreationFactoriesFromClient.mockResolvedValue([factory, otherFactory]);
  server.loadSessionRepositoryOptionsFromClient.mockResolvedValue(options);
  await loadSessionRepositories(cacheKey);
  const view = render(<Host {...props} />);
  await settle();
  return view;
}

const dialog = () => screen.getByRole("dialog", { name: "New session" });
const prompt = () => document.querySelector<HTMLTextAreaElement>("#session-prompt")!;
const linear = () => document.querySelector<HTMLInputElement>("#session-linear");
const button = (name: string) =>
  [...dialog().querySelectorAll("button")].find((element) => element.textContent === name);
const submitButton = () => dialog().querySelector<HTMLButtonElement>('button[type="submit"]')!;
const change = (field: Element, value: string) => fireEvent.change(field, { target: { value } });
function writeLinear(value: string) {
  if (!linear()) fireEvent.click(button("Link Linear issue")!);
  change(linear()!, value);
}
const addImages = (files: File[]) =>
  fireEvent.change(screen.getByLabelText("Add images"), { target: { files } });
const image = (name: string) => new File(["proof"], name, { type: "image/png" });
const uploaded = (id: string, fileName: string) => ({
  contentType: "image/png" as const,
  fileName,
  id,
  sizeBytes: 5,
});
const escape = () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });

const word = fc.stringMatching(/^[a-z]{3,10}$/);
const issueLink = fc
  .tuple(fc.constantFrom("WAL", "ops", "A1"), fc.integer({ max: 9_999, min: 1 }), word)
  .map(([team, number, slug]) => `https://linear.app/acme/issue/${team}-${number}/${slug}`);
const otherLink = fc.oneof(
  word.map((path) => `https://example.com/acme/issue/WAL-1/${path}`),
  word.map((path) => `https://linear.app/acme/project/${path}`),
  word,
);

describe("New session dialog", () => {
  // Fix: 259681fe (#239), dad890e4 (#323)
  it("sends a request, by shortcut, button or form submit, exactly when it has a prompt or a Linear issue link and the Linear field, blurred or not, holds nothing but an issue link", async () => {
    const link = fc.oneof(
      issueLink.map((value) => ({ ok: true, value })),
      otherLink.map((value) => ({ ok: false, value })),
      fc.constantFrom("", " ").map((value) => ({ ok: true, value })),
    );
    const edits = fc.array(fc.record({ blur: fc.boolean(), link }), { maxLength: 3 });
    const ways = {
      button: () => fireEvent.click(submitButton()),
      control: () => fireEvent.keyDown(prompt(), { ctrlKey: true, key: "Enter" }),
      form: () => fireEvent.submit(prompt().form!),
      meta: () => fireEvent.keyDown(linear()!, { key: "Enter", metaKey: true }),
    };
    const way = fc.constantFrom(...(Object.keys(ways) as (keyof typeof ways)[]));
    const blank = fc.constantFrom("", " ", "\n\t");
    await fc.assert(
      fc.asyncProperty(
        edits,
        fc.record({ blur: fc.boolean(), link, submit: way, text: fc.oneof(blank, word) }),
        word,
        otherLink,
        blank,
        issueLink,
        async (earlier, last, text, foreign, noText, issue) => {
          const linearOnly = { blur: false, link: { ok: true, value: issue }, text: noText };
          const cases = [
            last,
            { blur: false, link: { ok: false, value: foreign }, submit: "control" as const, text },
            { ...linearOnly, submit: "button" as const },
            { ...linearOnly, submit: "form" as const },
          ];
          for (const scenario of cases) {
            await start(sessionOptions());
            change(prompt(), scenario.text);
            for (const edit of [...earlier, scenario]) {
              writeLinear(edit.link.value);
              if (edit.blur) fireEvent.blur(linear()!);
            }
            ways[scenario.submit]();
            await settle();
            const hasWork = `${scenario.text}${scenario.link.value}`.trim() !== "";
            expect(server.createSessionFromClient).toHaveBeenCalledTimes(
              scenario.link.ok && hasWork ? 1 : 0,
            );
          }
        },
      ),
      { numRuns: 8 },
    );
  });

  // Fix: 1673699c (#262)
  it("names every visible form error in the description of the prompt and Linear fields, and announces the Linear error", async () => {
    const describedBy = (field: Element) =>
      (field.getAttribute("aria-describedby") ?? "")
        .split(" ")
        .filter(Boolean)
        .map((id) => document.getElementById(id));
    const step = fc.oneof(
      fc.record({ kind: fc.constant("link" as const), value: fc.oneof(issueLink, otherLink) }),
      fc.record({ kind: fc.constant("refused" as const), value: word }),
    );
    await fc.assert(
      fc.asyncProperty(
        fc.array(step, { maxLength: 3 }),
        issueLink,
        otherLink,
        async (steps, good, bad) => {
          await start(sessionOptions());
          change(prompt(), "Build it");
          const ending = [
            { kind: "refused" as const, value: "refused before a link" },
            { kind: "link" as const, value: good },
            { kind: "refused" as const, value: "refused with a link" },
            { kind: "link" as const, value: bad },
          ];
          const seen = { form: 0, linear: 0 };
          for (const { kind, value } of [...steps, ...ending]) {
            if (kind === "link") {
              writeLinear(value);
              fireEvent.blur(linear()!);
            } else {
              server.createSessionFromClient.mockRejectedValueOnce(
                new SessionCreationRejectedError(`Error: ${value}`, 422),
              );
              fireEvent.submit(prompt().form!);
            }
            await settle();
            for (const field of dialog().querySelectorAll("[aria-describedby]")) {
              expect(describedBy(field)).not.toContain(null);
            }
            const formError = within(dialog()).queryByText(/^Error: /);
            if (formError) {
              seen.form += 1;
              for (const field of [prompt(), linear()]) {
                if (!field) continue;
                expect(describedBy(field).some((element) => element?.contains(formError))).toBe(
                  true,
                );
              }
            }
            const linearError = within(dialog()).queryByText("Paste a Linear issue link.");
            if (linearError) {
              seen.linear += 1;
              expect(describedBy(linear()!)).toContain(linearError);
              expect(linearError.closest('[role="alert"], [aria-live]')).not.toBeNull();
            }
          }
          expect(seen.form).toBeGreaterThan(0);
          expect(seen.linear).toBeGreaterThan(0);
        },
      ),
      { numRuns: 12 },
    );
  });

  // Fix: 4245e123 (#410)
  it("shows the same prompt, Linear link, repository, Plan auto-approval and images after every Escape or Close, until the draft is discarded", async () => {
    const edit = fc.oneof(
      fc.record({ field: fc.constant("prompt" as const), value: word }),
      fc.record({ field: fc.constant("link" as const), value: fc.oneof(issueLink, otherLink) }),
      fc.record({
        field: fc.constant("repository" as const),
        value: fc.constantFrom("acme/app-1", "acme/app-2"),
      }),
      fc.record({ field: fc.constant("approval" as const), value: fc.constant("") }),
      fc.record({ field: fc.constant("image" as const), value: word }),
    );
    const visit = fc.record({
      close: fc.constantFrom("Escape", "Close"),
      edits: fc.array(edit, { maxLength: 3 }),
    });
    const approval = () => screen.getByRole<HTMLInputElement>("checkbox", { name: /Auto-approve/ });
    const repository = () => screen.getByRole("combobox", { name: "Repository" });
    const shown = () => ({
      approval: approval().checked,
      images: [...dialog().querySelectorAll('[aria-label="Attachments"] li')].map(
        (item) => item.textContent?.match(/[a-z]+\.png/)?.[0],
      ),
      link: linear()?.value ?? "",
      prompt: prompt().value,
      repository: repository().textContent,
    });
    await fc.assert(
      fc.asyncProperty(fc.array(visit, { maxLength: 3 }), word, async (visits, lastPrompt) => {
        await start(sessionOptions({ canAutoApprovePlanStage: true }));
        server.uploadSessionAttachmentFromClient.mockImplementation(async ({ file }) =>
          uploaded(crypto.randomUUID(), file.name),
        );
        const empty = {
          approval: false,
          images: [] as string[],
          link: "",
          prompt: "",
          repository: "acme/app-1",
        };
        let draft = empty;
        const ending = {
          close: "Escape",
          edits: [{ field: "prompt" as const, value: lastPrompt }],
        };
        for (const { close, edits } of [...visits, ending]) {
          for (const { field, value } of edits) {
            if (field === "prompt") {
              change(prompt(), value);
              draft = { ...draft, prompt: value };
            } else if (field === "link") {
              writeLinear(value);
              draft = { ...draft, link: value };
            } else if (field === "repository") {
              fireEvent.click(repository());
              fireEvent.click(screen.getByRole("option", { name: value }));
              draft = { ...draft, repository: value };
            } else if (field === "approval") {
              fireEvent.click(approval());
              draft = { ...draft, approval: !draft.approval };
            } else if (draft.images.length < 5) {
              addImages([image(`${value}.png`)]);
              draft = { ...draft, images: [...draft.images, `${value}.png`] };
            }
            await settle();
          }
          if (close === "Escape") escape();
          else fireEvent.click(button("Close")!);
          await settle();
          expect(screen.queryByRole("dialog")).toBeNull();
          fireEvent.click(screen.getByTestId("reopen"));
          await settle();
          expect(shown()).toEqual(draft);
        }
        fireEvent.click(button("Discard draft")!);
        await settle();
        fireEvent.click(screen.getByTestId("reopen"));
        await settle();
        expect(shown()).toEqual(empty);
      }),
      { numRuns: 8 },
    );
  });

  // Fix: 4245e123 (#410)
  it("deletes every image upload that finishes, before or after the composer is torn down without a submit, exactly once", async () => {
    const upload = fc.record({ late: fc.boolean(), succeeds: fc.boolean() });
    await fc.assert(
      fc.asyncProperty(
        fc.array(upload, { maxLength: 4 }),
        fc.constantFrom("unmount", "other workspace", "other account"),
        fc.infiniteStream(fc.nat()),
        async (others, teardown, order) => {
          const view = await start(sessionOptions());
          const uploads = [...others, { late: true, succeeds: true }].map((item, index) => ({
            ...item,
            id: `attachment-${index}`,
            pending: Promise.withResolvers<SessionAttachmentUploadResponse>(),
            rank: order.next().value ?? 0,
          }));
          for (const { pending } of uploads) {
            server.uploadSessionAttachmentFromClient.mockReturnValueOnce(pending.promise);
          }
          addImages(uploads.map(({ id }) => image(`${id}.png`)));
          const finish = async (late: boolean) => {
            const due = uploads.filter((item) => item.late === late);
            for (const { id, pending, succeeds } of due.sort((a, b) => a.rank - b.rank)) {
              if (succeeds) pending.resolve(uploaded(id, `${id}.png`));
              else pending.reject(new Error("Upload failed"));
              await settle();
            }
          };
          await finish(false);
          if (teardown === "unmount") view.unmount();
          else if (teardown === "other workspace")
            view.rerender(<Host workspaceId="workspace-2" />);
          else view.rerender(<Host userId="user-2" />);
          await settle();
          await finish(true);
          const deleted = server.deletePendingSessionAttachmentFromClient.mock.calls
            .map(([input]) => `${input.workspaceId}/${input.attachmentId}`)
            .sort();
          const orphans = uploads.filter(({ succeeds }) => succeeds);
          expect(deleted).toEqual(orphans.map(({ id }) => `${workspaceId}/${id}`).sort());
        },
      ),
      { numRuns: 15 },
    );
  });

  // Fix: 31ef8d1e (#613)
  it("scrolls its fields and keeps the Discard, Close and Start actions outside every scrolling box, or on phones pinned to the bottom of one", async () => {
    const styleOf = await createClassStyler();
    /**
     * Whether an `overflow: auto` box never overflows, because a flex column of shrinkable boxes
     * leads from it to a scrolling box that gives up the missing height instead.
     */
    const staysStill = (box: Element, widthRem: number): boolean => {
      const at = { coarsePointer: false, widthRem };
      const { display, "flex-direction": direction } = styleOf(box.className, at);
      if (display !== "flex" || direction !== "column") return false;
      return [...box.children].some((child) => {
        const style = styleOf(child.className, at);
        if (style["flex-shrink"] === "0" || /^(none|\S+ 0\b)/.test(style.flex ?? "")) return false;
        if (/auto|scroll/.test(style["overflow-y"] ?? "")) return true;
        return lengthInRem(style["min-height"]) === 0 && staysStill(child, widthRem);
      });
    };
    /** The boxes that can scroll the element out of view; a pinned ancestor stays in the nearest one. */
    const scrollers = (element: Element, widthRem: number) => {
      const found: Element[] = [];
      let pinned = false;
      for (let box = element.parentElement; box; box = box.parentElement) {
        const style = styleOf(box.className, { coarsePointer: false, widthRem });
        if (style.position === "sticky" && style.bottom === "0") pinned = true;
        // The overflow shorthand is a utility, which outranks the dialog's component rules.
        const clipped = style.overflow === "hidden";
        const scrolls = !clipped && /auto|scroll/.test(style["overflow-y"] ?? "");
        if (scrolls && !staysStill(box, widthRem)) {
          if (!pinned) found.push(box);
          pinned = false;
        }
        if (box.getAttribute("role") === "dialog") break;
      }
      return found;
    };
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          canAutoApprovePlanStage: fc.boolean(),
          canDraftSpecification: fc.boolean(),
          linearIssueLinking: fc.boolean(),
          repositories: fc.integer({ max: 3, min: 1 }),
          stages: fc.integer({ max: 3, min: 1 }),
        }),
        word,
        async (shape, text) => {
          await start(sessionOptions(shape));
          change(prompt(), text);
          if (shape.linearIssueLinking) writeLinear(text);
          for (const widthRem of [24, 80]) {
            for (const name of ["Discard draft", "Close"]) {
              expect(scrollers(button(name)!, widthRem), name).toEqual([]);
            }
            expect(scrollers(submitButton(), widthRem)).toEqual([]);
            for (const field of dialog().querySelectorAll("textarea, input, [role='combobox']")) {
              expect(scrollers(field, widthRem)).not.toHaveLength(0);
            }
          }
        },
      ),
      { numRuns: 5 },
    );
  });

  // Fix: 602aa53a (#925)
  it("keeps replaying one unconfirmed request, in the foreground and in the background, until a conflict or a changed-options or changed-images answer releases it", async () => {
    const answers = {
      conflict: () =>
        new SessionCreationRejectedError("Taken", 409, undefined, "session_request_conflict"),
      denied: () => new SessionCreationRejectedError("No", 403, undefined, "factory_access_denied"),
      images: () => new SessionAttachmentsChangedError("Images changed"),
      invalid: () => new SessionCreationRejectedError("Bad", 422),
      lost: () => new TypeError("Failed to fetch"),
      missing: () => new SessionCreationRejectedError("Gone", 404),
      options: () => new SessionOptionsChangedError("Options changed"),
      unreadable: () => new Error("No session creation receipt."),
    };
    type Answer = keyof typeof answers;
    const releases = new Set<Answer>(["conflict", "images", "options"]);
    const loses = new Set<Answer>(["lost", "unreadable"]);
    const answer = fc.constantFrom(...(Object.keys(answers) as Answer[]));
    await fc.assert(
      fc.asyncProperty(
        fc.array(answer, { maxLength: 5 }),
        fc.constantFrom<Answer>("denied", "invalid", "missing"),
        async (generated, refusal) => {
          for (const preview of [false, true]) {
            await start(sessionOptions(), { preview });
            change(prompt(), "Build it");
            const used = new Set<string>();
            let held: CreateSessionInput | null = null;
            for (const reply of [...generated, "conflict", "lost", refusal, "lost"] as Answer[]) {
              expect(submitButton().textContent).toContain(
                held ? "Retry original request" : "Start session",
              );
              server.createSessionFromClient.mockRejectedValueOnce(answers[reply]());
              fireEvent.click(submitButton());
              await settle();
              const sent: CreateSessionInput = server.createSessionFromClient.mock.calls.at(-1)![0];
              if (held) expect(sent).toEqual(held);
              else expect(used).not.toContain(sent.requestId);
              used.add(sent.requestId!);
              if (releases.has(reply)) held = null;
              else if (loses.has(reply)) held = sent;
            }
            expect(server.createSessionFromClient).toHaveBeenCalledTimes(generated.length + 4);
          }
        },
      ),
      { numRuns: 10 },
    );
  });

  // Fix: 54fde8b3 (#1045)
  it("reads the factory list again after a refusal exactly when it says the factory is archived, denied or missing, and stops offering a factory that is gone", async () => {
    const gone = [
      { code: "factory_archived", status: 409 },
      { code: "factory_access_denied", status: 403 },
      { code: undefined, status: 404 },
    ];
    const other = fc.record({
      code: fc.constantFrom(
        undefined,
        "factory_definition_required",
        "factory_execution_unready",
        "factory_pipeline_unavailable",
        "factory_repository_unavailable",
        "sandbox_connection_missing",
        "workspace_setup_required",
      ),
      status: fc.constantFrom(400, 403, 409, 422),
    });
    const refusals = fc.array(other, { maxLength: 3 });
    await fc.assert(
      fc.asyncProperty(refusals, fc.constantFrom(...gone), async (others, last) => {
        await start(sessionOptions(), { scope: { factory, kind: "factory" } });
        change(prompt(), "Build it");
        const loads = server.loadSessionCreationFactoriesFromClient;
        const known = loads.mock.calls.length;
        for (const refusal of [...others, last]) {
          expect(loads).toHaveBeenCalledTimes(known);
          if (refusal === last) loads.mockResolvedValue([otherFactory]);
          server.createSessionFromClient.mockRejectedValueOnce(
            new SessionCreationRejectedError("No", refusal.status, undefined, refusal.code),
          );
          fireEvent.click(submitButton());
          await settle();
        }
        expect(loads).toHaveBeenCalledTimes(known + 1);
        expect(dialog().textContent).not.toContain(factory.name);
      }),
      { numRuns: 8 },
    );
  });

  const target = fc.record({
    harness: fc.constantFrom("codex" as const, "claude-code" as const),
    modelKey: fc.constantFrom("openai/gpt-5.5", "anthropic/claude"),
    target: fc.constantFrom("primary" as const, "rule_fallback" as const),
    workerRuntime: fc.constantFrom("node" as const, "workerd" as const),
  });
  const routed = (targets: NonNullable<Options["routingOverrideOptions"]>["targets"]) => ({
    factoryDefinitionDigest: digest,
    ...(targets.length ? { routingOverrideOptions: { activationNumber: 1, targets } } : {}),
  });

  // Fix: 57ca27dd (#1022)
  it("gives routing override choices different names whenever the first eight characters of their definition revisions differ", async () => {
    await fc.assert(
      fc.asyncProperty(
        target,
        fc.uniqueArray(fc.uuid(), {
          maxLength: 4,
          minLength: 2,
          selector: (revision) => revision.slice(0, 8),
        }),
        fc.boolean(),
        async (shared, revisions, stageScoped) => {
          const targets = revisions.map((definitionRevisionId, index) => ({
            ...shared,
            definitionRevisionId,
            ruleId: uuid(200 + index),
            stageId: uuid(100),
          }));
          const options = sessionOptions(routed(targets));
          if (stageScoped) options.routingOverrideOptions!.stageScoped = true;
          await start(options);
          fireEvent.click(screen.getByRole("combobox", { name: /^Routing for/ }));
          const names = screen.getAllByRole("option").map((option) => option.textContent);
          expect(names).toHaveLength(revisions.length + 1);
          expect(new Set(names).size).toBe(names.length);
        },
      ),
      { numRuns: 10 },
    );
  });

  // Fix: 8faa3de3 (#1080)
  it("stays open when Escape closes any of its open selects: Factory, Repository, Workflow or Routing", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ max: 4, min: 2 }),
        fc.integer({ max: 2, min: 0 }),
        fc.array(target, { maxLength: 2 }),
        async (repositories, workflows, targets) => {
          published = Array.from({ length: workflows }, (_, index) => ({
            activationId: uuid(300 + index),
            label: `Workflow ${index}`,
            workflowId: uuid(400 + index),
          }));
          const overrides = targets.map((item, index) => ({
            ...item,
            ruleId: uuid(200 + index),
            stageId: uuid(100),
          }));
          await start(sessionOptions({ repositories, ...routed(overrides) }), {
            scope: { factory, kind: "factory" },
          });
          published = [];
          const selects = within(dialog()).getAllByRole("combobox");
          expect(selects).toHaveLength(2 + Number(workflows > 0) + Number(targets.length > 0));
          for (const select of selects) {
            fireEvent.click(select);
            await settle();
            expect(select.getAttribute("aria-expanded")).toBe("true");
            escape();
            await settle();
            expect(screen.queryByRole("dialog", { name: "New session" })).not.toBeNull();
            expect(select.getAttribute("aria-expanded")).toBe("false");
          }
        },
      ),
      { numRuns: 8 },
    );
  });

  // Fix: 9140d2c4 (#1198)
  it("lays out the same fields, workflow choice aside, for fresh, refreshing and out-of-date options, and enables Start only for fresh ones", async () => {
    /** Every field, action, heading and list in the dialog, without the refresh notice itself. */
    const layout = () =>
      [
        ...dialog().querySelectorAll<HTMLElement>(
          "input, textarea, button, legend, dt, ol, [role='group']",
        ),
      ]
        .filter((element) => element.textContent !== "Refresh session options")
        .map((element) => {
          if (element.getAttribute("aria-controls") === "session-options") return "Options";
          const label = element.id && dialog().querySelector(`label[for="${element.id}"]`);
          return [
            element.tagName,
            element.id.replace(/^radix-.*|.*_r_.*/, ""),
            element.getAttribute("aria-label") ?? (label || element).textContent,
          ].join(":");
        });
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          canAutoApprovePlanStage: fc.boolean(),
          canDraftSpecification: fc.boolean(),
          linearIssueLinking: fc.boolean(),
          repositories: fc.integer({ max: 3, min: 1 }),
          stages: fc.integer({ max: 3, min: 1 }),
        }),
        fc.option(fc.array(target, { maxLength: 2 })),
        async (shape, targets) => {
          const options = sessionOptions({
            ...shape,
            ...(targets
              ? routed(
                  targets.map((item, index) => ({
                    ...item,
                    ruleId: uuid(200 + index),
                    stageId: uuid(100),
                  })),
                )
              : {}),
          });
          const states = {
            failed: () => Promise.reject(new Error("Offline")),
            fresh: null,
            refreshing: () => new Promise<Options>(() => undefined),
          };
          const layouts: Record<string, string[]> = {};
          for (const [name, refresh] of Object.entries(states)) {
            const view = await start(options);
            if (refresh) {
              view.unmount();
              server.loadSessionRepositoryOptionsFromClient.mockImplementation(refresh);
              invalidateSessionRepositoryCache(workspaceId);
              render(<Host />);
              await settle();
            }
            change(prompt(), "Build it");
            layouts[name] = layout();
            expect(submitButton().disabled, name).toBe(name !== "fresh");
          }
          expect(layouts.refreshing).toEqual(layouts.fresh);
          expect(layouts.failed).toEqual(layouts.fresh);
        },
      ),
      { numRuns: 8 },
    );
  });
});
