// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { useReducer } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { BotChatView } from "./bot-chat-view";
import type { BotThreadPage } from "./bot-thread-contracts";
import {
  botThreadReducer,
  initialBotThreadState,
  type BotThreadAction,
  type BotThreadState,
  type PendingBotMessage,
} from "./bot-thread-state";

const LIMIT = 4;
const page: BotThreadPage = {
  bot: {
    color: "indigo",
    id: "bot",
    isDefault: true,
    job: "",
    look: "classic",
    name: "Wallie",
    status: "active",
  },
  hasMoreNewer: false,
  hasOlder: false,
  messages: [],
  turns: [],
};

let created: string[];
let revoked: string[];
beforeEach(() => {
  created = [];
  revoked = [];
  URL.createObjectURL = () => {
    created.push(`blob:preview-${created.length + 1}`);
    return created.at(-1)!;
  };
  URL.revokeObjectURL = (url) => void revoked.push(url);
});
afterEach(cleanup);

/** The thread as BotChat keeps it: one reducer, and uploads that succeed at once. */
function openThread(pending: PendingBotMessage[] = []) {
  let current!: BotThreadState;
  let dispatch!: (action: BotThreadAction) => void;
  let uploads = 0;
  let requests = 0;
  const removed: string[] = [];
  const ignore = () => {};
  function Thread() {
    const [state, send] = useReducer(botThreadReducer, page, (opened) => ({
      ...initialBotThreadState(opened),
      pending,
    }));
    current = state;
    dispatch = send;
    return (
      <BotChatView
        canManageWorkspace
        imageUploads={{
          remove: (id) => void removed.push(id),
          upload: async (file) => ({
            image: {
              contentType: "image/png",
              fileName: file.name,
              id: `up-${++uploads}`,
              sizeBytes: 1,
            },
            ok: true,
          }),
        }}
        initialNow="2026-12-19T10:00:00.000Z"
        olderStatus="idle"
        onConfirmCard={ignore}
        onDismissCard={ignore}
        onDismissPending={(requestId) => send({ requestId, type: "pending-dismissed" })}
        onLoadOlder={ignore}
        onRetryCardRecord={ignore}
        onSend={(text, requestId = `request-${++requests}`, images) =>
          send({ images, requestId, text, type: "send-started" })
        }
        state={state}
        workspaceSlug="paper"
      />
    );
  }
  const view = render(<Thread />);
  let files = 0;
  return {
    addImages: async (count: number) => {
      const picked = Array.from(
        { length: count },
        () => new File(["x"], `shot-${++files}.png`, { type: "image/png" }),
      );
      const input = view.container.querySelector("input[type=file]")!;
      await act(async () => void fireEvent.change(input, { target: { files: picked } }));
    },
    composer: () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message Wallie" }),
    /** Names of the images in the composer. */
    draftNames: () =>
      screen
        .queryAllByRole("button", { name: /^Remove / })
        .map((button) => button.getAttribute("aria-label")!.replace("Remove ", "")),
    dispatch: (action: BotThreadAction) => act(() => dispatch(action)),
    press: (name: RegExp | string, index = 0) => {
      const button = screen.queryAllByRole<HTMLButtonElement>("button", { name })[index];
      if (button && !button.disabled) fireEvent.click(button);
    },
    removed,
    /** Object URLs the page still shows. */
    shownPreviews: () =>
      [...view.container.querySelectorAll("img")]
        .map((image) => image.getAttribute("src") ?? "")
        .filter((source) => source.startsWith("blob:")),
    state: () => current,
    unmount: view.unmount,
  };
}

const step = fc.oneof(
  fc.record({ count: fc.integer({ min: 1, max: 3 }), type: fc.constant("add" as const) }),
  fc.record({ index: fc.nat(3), type: fc.constant("remove" as const) }),
  fc.record({
    type: fc.constantFrom("send" as const, "confirm" as const, "fail" as const),
  }),
  fc.record({
    type: fc.constantFrom("edit" as const, "retry" as const, "dismiss" as const),
  }),
);
type Step = typeof step extends fc.Arbitrary<infer S> ? S : never;

async function take(thread: ReturnType<typeof openThread>, action: Step, sequence: number) {
  const sending = thread.state().pending.find(({ status }) => status === "sending");
  switch (action.type) {
    case "add":
      return thread.addImages(Math.min(action.count, LIMIT - thread.draftNames().length));
    case "remove":
      return thread.press(/^Remove /, action.index);
    case "send":
      if (!thread.draftNames().length) await thread.addImages(1);
      fireEvent.change(thread.composer(), { target: { value: "Look" } });
      return thread.press("Send message");
    case "confirm":
      if (!sending) return;
      return thread.dispatch({
        message: {
          createdAt: "2026-12-19T10:00:00.000Z",
          id: `message-${sequence}`,
          images: (sending.images ?? []).map(({ contentType, fileName, id, sizeBytes }) => ({
            contentType,
            fileName,
            id,
            sizeBytes,
          })),
          requestId: sending.requestId,
          sequence,
          text: sending.text,
          turnId: `turn-${sequence}`,
          view: "user",
        },
        type: "send-succeeded",
      });
    case "fail":
      if (!sending) return;
      return thread.dispatch({
        error: "network",
        requestId: sending.requestId,
        type: "send-failed",
      });
    case "edit":
      return thread.press("Edit");
    case "retry":
      return thread.press("Retry");
    case "dismiss":
      return thread.press("Dismiss");
  }
}

describe("bot composer image invariants", () => {
  // Fix: 3e8764ee (#1339)
  it("holds exactly the image previews on screen while the thread is open, and releases each one once by the time it closes", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(step, { maxLength: 8 }), async (steps) => {
        created.length = 0;
        revoked.length = 0;
        const thread = openThread();
        // Every run also sends, edits, confirms and abandons an image.
        const types = ["send", "fail", "edit", "send", "confirm"] as const;
        const all: Step[] = [
          ...steps,
          ...types.map((type) => ({ type })),
          { count: 1, type: "add" },
        ];
        for (const [index, action] of all.entries()) {
          await take(thread, action, index + 1);
          const held = created.filter((url) => !revoked.includes(url));
          expect(held.toSorted()).toEqual([...new Set(thread.shownPreviews())].toSorted());
        }
        thread.unmount();
        expect(revoked.toSorted()).toEqual(created.toSorted());
        expect(created.length).toBeGreaterThan(0);
      }),
      { numRuns: 25 },
    );
  });

  // Fix: 3e8764ee (#1339)
  it("moves all of a failed message's images into the composer on Edit, or changes nothing and says how many are over the limit", async () => {
    for (let drafted = 0; drafted <= LIMIT; drafted += 1) {
      for (let failed = 0; failed <= LIMIT; failed += 1) {
        const images = Array.from({ length: failed }, (_, index) => ({
          contentType: "image/png" as const,
          fileName: `failed-${index + 1}.png`,
          id: `failed-${index + 1}`,
          sizeBytes: 1,
        }));
        const thread = openThread([
          { error: "network", images, requestId: "failed", status: "failed", text: "The shots" },
        ]);
        if (drafted) await thread.addImages(drafted);
        fireEvent.change(thread.composer(), { target: { value: "Draft" } });
        const before = thread.draftNames();
        expect(before).toHaveLength(drafted);

        thread.press("Edit");

        const over = drafted + failed - LIMIT;
        const waiting = thread.state().pending.map(({ requestId }) => requestId);
        const says = screen.queryByText(/A message can have up to 4 images/)?.textContent ?? null;
        const outcome = {
          images: thread.draftNames(),
          says,
          text: thread.composer().value,
          waiting,
        };
        expect(outcome).toEqual(
          over > 0
            ? {
                images: before,
                says: expect.stringContaining(`Remove ${over} image`),
                text: "Draft",
                waiting: ["failed"],
              }
            : {
                images: [...before, ...images.map(({ fileName }) => fileName)],
                says: null,
                text: "Draft\n\nThe shots",
                waiting: [],
              },
        );
        expect(thread.removed).toEqual([]);
        thread.unmount();
      }
    }
  });
});
