// @vitest-environment jsdom
import { readFileSync } from "node:fs";

import { cleanup, fireEvent, render } from "@testing-library/react";
import fc from "fast-check";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  loadStylesheet,
  sourceFiles,
  type Screen,
  type Stylesheet,
} from "@/app/stylesheet.fixtures";

import { testCard, testCardMessage, testNewSessionCard } from "./bot-card.fixtures";
import { BotChatView } from "./bot-chat-view";
import { BotPageContent } from "./bot-page.server";
import type { BotThreadMessage, BotThreadPage } from "./bot-thread-contracts";
import { initialBotThreadState, type PendingBotMessage } from "./bot-thread-state";

const mocks = vi.hoisted(() => ({ page: vi.fn() }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("not found");
  },
  redirect: () => {
    throw new Error("redirected");
  },
  useRouter: () => ({}),
}));
vi.mock("@/features/workspaces/authenticated-context", () => ({
  isWorkspaceOperator: () => true,
  loadAuthenticatedWorkspaceContext: async () => ({
    currentMember: { is_active: true, kind: "human" },
    supabase: { rpc: async () => ({ data: { id: "bot" }, error: null }) },
    workspace: { id: "workspace", slug: "paper" },
  }),
}));
vi.mock("./bot-thread.server", () => ({ readBotThread: async () => mocks.page() }));

const NOW = "2026-12-19T10:00:00.000Z";
type Bot = { status: "active" | "archived"; name: string };

const threadPage = (bot: Bot, messages: BotThreadMessage[]): BotThreadPage => ({
  bot: { color: "indigo", id: "bot", isDefault: true, job: "", look: "classic", ...bot },
  hasMoreNewer: false,
  hasOlder: messages.length > 2,
  messages,
  turns: [],
});

/** Every kind of row a thread shows, in any order. */
const messages = fc
  .array(
    fc.record({
      kind: fc.constantFrom("user", "bot", "card", "new session", "event", "memory"),
      text: fc.lorem(),
    }),
    { maxLength: 8 },
  )
  .map((items) =>
    items.map(({ kind, text }, index) => {
      const sequence = index + 1;
      const base = {
        createdAt: `2026-12-19T09:${String(index).padStart(2, "0")}:00.000Z`,
        id: `message-${sequence}`,
        requestId: `request-${sequence}`,
        sequence,
        turnId: kind === "user" || kind === "bot" ? `turn-${sequence}` : null,
      };
      const bodies: Record<typeof kind, () => object> = {
        bot: () => ({ html: `<p>${text}</p>`, view: "bot" }),
        card: () => testCardMessage(testCard("request_changes", { text }), sequence),
        event: () => ({
          event: {
            artifactId: null,
            clarificationId: null,
            event: "review_ready",
            reason: null,
            sentence: text,
            session: {
              id: `s${index}`,
              number: sequence,
              path: "/w/paper/sessions/1",
              title: text,
            },
            stageName: "Plan",
          },
          view: "session_event",
        }),
        memory: () => ({
          memory: { by: "wallie", change: "saved", note: text, noteId: `note-${index}` },
          view: "memory",
        }),
        "new session": () => testCardMessage(testNewSessionCard(), sequence),
        user: () => ({ text, view: "user" }),
      };
      return { ...base, ...bodies[kind]() } as BotThreadMessage;
    }),
  );
const bot = fc.record({
  name: fc.constantFrom("Wallie", "Research"),
  status: fc.constantFrom<Bot["status"]>("active", "active", "archived"),
});
const failedMessage: PendingBotMessage = {
  error: "network",
  requestId: "failed",
  status: "failed",
  text: "Which runs failed?",
};

function chat(page: BotThreadPage, pending: PendingBotMessage[] = []) {
  const ignore = () => {};
  return (
    <BotChatView
      canManageWorkspace
      initialNow={NOW}
      olderStatus="idle"
      onConfirmCard={ignore}
      onDismissCard={ignore}
      onDismissPending={ignore}
      onLoadOlder={ignore}
      onRetryCardRecord={ignore}
      onSend={ignore}
      state={{ ...initialBotThreadState(page), pending }}
      workspaceSlug="paper"
    />
  );
}

/** The elements from `inner`'s parent out to and including `outer`. */
function ancestors(inner: Element, outer: Element) {
  const path: Element[] = [];
  for (let node = inner.parentElement; node; node = node.parentElement) {
    path.push(node);
    if (node === outer) return path;
  }
  throw new Error("Not inside.");
}

let styles: Stylesheet;
beforeAll(async () => {
  // Every class a bot component, or a shared component inside one, can carry.
  const files = sourceFiles(/\.tsx?$/).filter((path) =>
    /\/src\/(?:features\/bots|components)\//.test(path),
  );
  const text = files.map((path) => readFileSync(path, "utf8")).join(" ");
  styles = await loadStylesheet(new Set(text.split(/[\s"'`]+/)));
}, 60_000);
afterEach(cleanup);

const screenOf = (width: number): Screen => ({
  containers: { pane: width },
  height: 900,
  width,
});
const width = fc.oneof(
  fc.constantFrom(320, 390, 768, 1280, 2560),
  fc.integer({ max: 3000, min: 320 }),
);

describe("bot chat invariants", () => {
  // Fix: 6dd60865 (#1324)
  it("keeps every absolutely positioned element of the bot thread, hidden text included, anchored inside the thread's scroller", () => {
    let hidden = 0;
    fc.assert(
      fc.property(bot, messages, fc.boolean(), width, (summary, thread, unsent, pixels) => {
        const root = document.createElement("div");
        root.innerHTML = renderToStaticMarkup(
          chat(threadPage(summary, thread), unsent ? [failedMessage] : []),
        );
        const scroller = root.querySelector("[data-bot-thread-scroller]")!;
        const screen = screenOf(pixels);
        const position = (element: Element) => styles.value(element, "position", screen);
        expect(styles.value(scroller, ["overflow-y", "overflow"], screen)).toBe("auto");
        for (const element of scroller.querySelectorAll("*")) {
          if (position(element) !== "absolute") continue;
          if (element.classList.contains("sr-only")) hidden += 1;
          const anchor = ancestors(element, root).find((node) =>
            ["absolute", "fixed", "relative", "sticky"].includes(position(node) ?? ""),
          );
          expect(anchor && scroller.contains(anchor)).toBe(true);
        }
      }),
      { numRuns: 30 },
    );
    expect(hidden).toBeGreaterThan(0);
  });

  // Fix: 6dd60865 (#1324)
  it("lets the bot page and its thread scroller span any window, and keeps the header, messages and composer in one reading column", async () => {
    await fc.assert(
      fc.asyncProperty(bot, messages, width, async (summary, thread, pixels) => {
        mocks.page.mockReturnValue(threadPage(summary, thread));
        // In the document, so theme variables declared on the root resolve.
        const root = document.body.appendChild(document.createElement("div"));
        root.innerHTML = renderToStaticMarkup(await BotPageContent({ workspaceSlug: "paper" }));
        const screen = screenOf(pixels);
        const inset = (element: Element) =>
          [
            ["max-width"],
            ["padding-left", "padding-inline-start", "padding-inline", "padding"],
            ["padding-right", "padding-inline-end", "padding-inline", "padding"],
            ["margin-left", "margin-inline-start", "margin-inline", "margin"],
            ["margin-right", "margin-inline-end", "margin-inline", "margin"],
          ].flatMap((props) => {
            const value = styles.value(element, props, screen);
            return value === null || ["0", "0px", "none", "100%"].includes(value) ? [] : [value];
          });
        const scroller = root.querySelector("[data-bot-thread-scroller]")!;
        for (const element of [scroller, ...ancestors(scroller, root.firstElementChild!)])
          expect(inset(element)).toEqual([]);

        const contents = ["[data-bot-header]", "[data-bot-thread-scroller] :is(ol, h2)", "form"]
          .map((selector) => root.querySelector(selector))
          .filter((element) => element !== null);
        expect(contents.length).toBeGreaterThanOrEqual(2);
        for (const element of contents) {
          const limits = ancestors(element, root)
            .map((node) => styles.value(node, "max-width", screen))
            .filter((value) => value !== null);
          expect(limits).toContain("48rem");
        }
        root.remove();
      }),
      { numRuns: 30 },
    );
  });

  // Fix: 6dd60865 (#1324)
  it("scrolls the thread by every wheel event in the app shell whose target is outside it and does not scroll itself", () => {
    const { container } = render(
      <>
        <div data-app-shell="">
          <header />
          <aside>
            <section>
              <p />
            </section>
          </aside>
          <main>{chat(threadPage({ name: "Wallie", status: "active" }, []))}</main>
        </div>
        <div role="dialog">
          <p />
        </div>
      </>,
    );
    const find = (selector: string) => container.querySelector<HTMLElement>(selector)!;
    const thread = find("[data-bot-thread-scroller]");
    const page = 600;
    const size = (element: HTMLElement, scrollHeight: number, clientHeight: number) => {
      Object.defineProperty(element, "scrollHeight", { configurable: true, value: scrollHeight });
      Object.defineProperty(element, "clientHeight", { configurable: true, value: clientHeight });
    };
    size(thread, 9000, page);
    /** Targets, and the box around each that may scroll by itself. */
    const targets = {
      composer: { box: "main textarea", target: "main textarea" },
      dialog: { box: "[role=dialog]", target: "[role=dialog] p" },
      header: { box: "[data-bot-header]", target: "[data-bot-header] h1" },
      sidebar: { box: "aside", target: "aside p" },
      thread: { box: "[data-bot-thread-scroller] div", target: "[data-bot-thread-scroller] h2" },
      "top bar": { box: "header", target: "header" },
    };
    fc.assert(
      fc.property(
        fc.record({
          box: fc.record({
            overflows: fc.boolean(),
            overflowY: fc.constantFrom("auto", "scroll", "hidden", "visible"),
          }),
          ctrlKey: fc.oneof({ weight: 4, arbitrary: fc.constant(false) }, fc.boolean()),
          deltaMode: fc.constantFrom(0, 1, 2),
          deltaY: fc.integer({ max: 40, min: -40 }),
          where: fc.constantFrom(...(Object.keys(targets) as (keyof typeof targets)[])),
        }),
        ({ box, ctrlKey, deltaMode, deltaY, where }) => {
          const { box: boxSelector, target } = targets[where];
          const element = find(boxSelector);
          element.style.overflowY = box.overflowY;
          size(element, box.overflows ? 400 : 100, 100);
          thread.scrollTop = 30_000;

          fireEvent.wheel(find(target), { ctrlKey, deltaMode, deltaY });

          const scrollsItself = box.overflows && ["auto", "scroll"].includes(box.overflowY);
          const forwarded = !ctrlKey && where !== "thread" && where !== "dialog" && !scrollsItself;
          const pixels = deltaY * { 0: 1, 1: 20, 2: page }[deltaMode as 0 | 1 | 2];
          expect(thread.scrollTop - 30_000).toBe(forwarded ? pixels : 0);
          element.style.overflowY = "";
        },
      ),
      { numRuns: 200 },
    );
  });
});
