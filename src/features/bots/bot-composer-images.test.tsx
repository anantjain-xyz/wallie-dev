// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useReducer } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { BotChatView } from "./bot-chat-view";
import type { BotImageUploads } from "./bot-image-drafts";
import type { BotThreadMessage, BotThreadPage } from "./bot-thread-contracts";
import {
  botThreadReducer,
  initialBotThreadState,
  type BotThreadAction,
  type PendingBotMessage,
} from "./bot-thread-state";

afterEach(cleanup);
beforeAll(() => {
  URL.createObjectURL = vi.fn(() => "blob:preview");
  URL.revokeObjectURL = vi.fn();
});

const bot = {
  id: "bot",
  name: "Wallie",
  status: "active",
  isDefault: true,
  job: "",
  look: "classic",
  color: "indigo",
} as const;
const page = (messages: BotThreadMessage[] = []): BotThreadPage => ({
  bot,
  messages,
  turns: [],
  hasOlder: false,
  hasMoreNewer: false,
});
const png = (name = "shot.png", size = 10) =>
  new File([new Uint8Array(size)], name, { type: "image/png" });
const uploaded = (id: string, fileName = "shot.png") => ({
  id,
  fileName,
  contentType: "image/png" as const,
  sizeBytes: 10,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

function renderComposer(uploads: Partial<BotImageUploads> = {}, messages: BotThreadMessage[] = []) {
  const onSend = vi.fn();
  const imageUploads: BotImageUploads = {
    upload:
      uploads.upload ??
      vi.fn(async (file: File) => ({ ok: true as const, image: uploaded("i1", file.name) })),
    remove: uploads.remove ?? vi.fn(),
  };
  render(
    <BotChatView
      canManageWorkspace
      imageUploads={imageUploads}
      initialNow="2026-12-19T10:00:00.000Z"
      olderStatus="idle"
      onConfirmCard={vi.fn()}
      onDismissCard={vi.fn()}
      onDismissPending={vi.fn()}
      onLoadOlder={vi.fn()}
      onRetryCardRecord={vi.fn()}
      onSend={onSend}
      state={initialBotThreadState(page(messages))}
      workspaceSlug="acme"
    />,
  );
  const fileInput = document.querySelector<HTMLInputElement>("input[type=file]")!;
  return {
    imageUploads,
    onSend,
    fileInput,
    composer: screen.getByRole("textbox", { name: "Message Wallie" }),
    send: () => screen.getByRole("button", { name: "Send message" }),
  };
}

describe("bot composer images", () => {
  it("offers a labelled attach button for PNG, JPEG and WebP only", () => {
    const { fileInput } = renderComposer();
    expect(screen.getByRole("button", { name: "Attach images" })).toBeEnabled();
    expect(fileInput).toHaveAttribute("accept", "image/png,image/jpeg,image/webp");
    expect(fileInput).toHaveAttribute("multiple");
  });

  it("uploads a picked image, shows it, and sends its id with the text", async () => {
    const pending = deferred<{ ok: true; image: ReturnType<typeof uploaded> }>();
    const upload = vi.fn(() => pending.promise);
    const { composer, fileInput, onSend, send } = renderComposer({ upload });
    fireEvent.change(fileInput, { target: { files: [png()] } });
    expect(upload).toHaveBeenCalledTimes(1);
    expect(screen.getByAltText("Preview of shot.png")).toBeInTheDocument();
    expect(document.querySelector("[data-bot-image-status]")).toHaveTextContent(
      "Uploading 1 image.",
    );
    fireEvent.change(composer, { target: { value: "What is this?" } });
    // Still uploading: Send waits and says why.
    expect(send()).toBeDisabled();
    expect(
      screen.getByText("Send is available once the images finish uploading."),
    ).toBeInTheDocument();
    await act(async () => pending.resolve({ ok: true, image: uploaded("i1") }));
    expect(document.querySelector("[data-bot-image='ready']")).not.toBeNull();
    expect(send()).toBeEnabled();
    fireEvent.click(send());
    expect(onSend).toHaveBeenCalledWith("What is this?", undefined, [
      { ...uploaded("i1"), previewUrl: "blob:preview" },
    ]);
    expect(document.querySelector("[data-bot-image]")).toBeNull();
  });

  it("needs text to send with images and says so", async () => {
    const { fileInput, send } = renderComposer();
    await act(async () => fireEvent.change(fileInput, { target: { files: [png()] } }));
    expect(send()).toBeDisabled();
    expect(screen.getByText("Add a message to send with the images.")).toBeInTheDocument();
  });

  it("adds images pasted into the textarea and leaves a text paste alone", async () => {
    const { composer, imageUploads } = renderComposer();
    const text = fireEvent.paste(composer, {
      clipboardData: { files: [], items: [], getData: () => "hello" },
    });
    expect(text).toBe(true);
    expect(imageUploads.upload).not.toHaveBeenCalled();
    let notPrevented = true;
    await act(async () => {
      notPrevented = fireEvent.paste(composer, {
        clipboardData: { files: [png("pasted.png")], items: [] },
      });
    });
    expect(notPrevented).toBe(false);
    expect(imageUploads.upload).toHaveBeenCalledTimes(1);
    expect(screen.getByAltText("Preview of pasted.png")).toBeInTheDocument();
  });

  it("highlights the composer while files are dragged and adds dropped images", async () => {
    const { composer, imageUploads } = renderComposer();
    const box = composer.parentElement!;
    const dataTransfer = {
      files: [png("dropped.png")],
      items: [],
      types: ["Files"],
      dropEffect: "",
    };
    fireEvent.dragOver(box, { dataTransfer });
    expect(box).toHaveAttribute("data-bot-drop", "active");
    await act(async () => fireEvent.drop(box, { dataTransfer }));
    expect(box).not.toHaveAttribute("data-bot-drop");
    expect(imageUploads.upload).toHaveBeenCalledTimes(1);
    expect(screen.getByAltText("Preview of dropped.png")).toBeInTheDocument();
  });

  it("refuses other types, images over 4 MB and a fifth image inline, uploading nothing", async () => {
    const { fileInput, imageUploads } = renderComposer();
    fireEvent.change(fileInput, {
      target: { files: [new File(["x"], "notes.pdf", { type: "application/pdf" })] },
    });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "notes.pdf isn’t a PNG, JPEG or WebP image.",
    );
    fireEvent.change(fileInput, { target: { files: [png("big.png", 4 * 1024 * 1024 + 1)] } });
    expect(screen.getByRole("alert")).toHaveTextContent("big.png is over 4 MB.");
    fireEvent.change(fileInput, {
      target: { files: ["a", "b", "c", "d", "e"].map((name) => png(`${name}.png`)) },
    });
    expect(screen.getByRole("alert")).toHaveTextContent("A message can have up to 4 images.");
    expect(imageUploads.upload).not.toHaveBeenCalled();
  });

  it("offers Retry and Remove on a failed upload, and Send waits until it is settled", async () => {
    const upload = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: "Couldn’t upload the image. Retry." })
      .mockResolvedValueOnce({ ok: true, image: uploaded("i2") });
    const { composer, fileInput, send } = renderComposer({ upload });
    fireEvent.change(composer, { target: { value: "Look" } });
    await act(async () => fireEvent.change(fileInput, { target: { files: [png()] } }));
    expect(document.querySelector("[data-bot-image='error']")).not.toBeNull();
    expect(send()).toBeDisabled();
    expect(screen.getByRole("button", { name: "Remove shot.png" })).toBeInTheDocument();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Retry shot.png" })));
    expect(upload).toHaveBeenCalledTimes(2);
    expect(send()).toBeEnabled();
  });

  it("removes an uploaded image from the composer and the server", async () => {
    const { fileInput, imageUploads } = renderComposer();
    await act(async () => fireEvent.change(fileInput, { target: { files: [png()] } }));
    fireEvent.click(screen.getByRole("button", { name: "Remove shot.png" }));
    expect(imageUploads.remove).toHaveBeenCalledWith("i1");
    expect(document.querySelector("[data-bot-image]")).toBeNull();
  });

  it("retries a failed send with its request id and images", () => {
    const onSend = vi.fn();
    const images = [{ ...uploaded("i9"), previewUrl: "blob:preview" }];
    render(
      <BotChatView
        canManageWorkspace
        imageUploads={{ upload: vi.fn(), remove: vi.fn() }}
        initialNow="2026-12-19T10:00:00.000Z"
        olderStatus="idle"
        onConfirmCard={vi.fn()}
        onDismissCard={vi.fn()}
        onDismissPending={vi.fn()}
        onLoadOlder={vi.fn()}
        onRetryCardRecord={vi.fn()}
        onSend={onSend}
        state={{
          ...initialBotThreadState(page()),
          pending: [
            { requestId: "req", text: "again", images, status: "failed", error: "network" },
          ],
        }}
        workspaceSlug="acme"
      />,
    );
    expect(screen.getByAltText("shot.png")).toHaveAttribute("src", "blob:preview");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onSend).toHaveBeenCalledWith("again", "req", images);
  });

  it("releases a sent image's preview once the server confirms it, and the rest on leaving", async () => {
    let next = 0;
    vi.mocked(URL.createObjectURL).mockImplementation(() => `blob:preview-${++next}`);
    vi.mocked(URL.revokeObjectURL).mockClear();
    const imageUploads: BotImageUploads = {
      upload: vi.fn(async (file: File) => ({
        ok: true as const,
        image: uploaded(file.name === "a.png" ? "ia" : "ib", file.name),
      })),
      remove: vi.fn(),
    };
    let dispatch!: (action: BotThreadAction) => void;
    // Like BotChat: Send adds the unconfirmed message in the same update.
    function Thread() {
      const [state, send] = useReducer(botThreadReducer, page(), initialBotThreadState);
      dispatch = send;
      return (
        <BotChatView
          canManageWorkspace
          imageUploads={imageUploads}
          initialNow="2026-12-19T10:00:00.000Z"
          olderStatus="idle"
          onConfirmCard={vi.fn()}
          onDismissCard={vi.fn()}
          onDismissPending={vi.fn()}
          onLoadOlder={vi.fn()}
          onRetryCardRecord={vi.fn()}
          onSend={(text, requestId = "r1", images) =>
            send({ type: "send-started", requestId, text, images })
          }
          state={state}
          workspaceSlug="acme"
        />
      );
    }
    const { unmount } = render(<Thread />);
    const fileInput = document.querySelector<HTMLInputElement>("input[type=file]")!;
    await act(async () => fireEvent.change(fileInput, { target: { files: [png("a.png")] } }));
    fireEvent.change(screen.getByRole("textbox", { name: "Message Wallie" }), {
      target: { value: "Look" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    // The unconfirmed message still shows the local preview.
    expect(screen.getByAltText("a.png")).toHaveAttribute("src", "blob:preview-1");
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    // Confirmed: the message now shows the image route, so the preview goes.
    act(() =>
      dispatch({
        type: "send-succeeded",
        message: {
          id: "m1",
          sequence: 1,
          requestId: "r1",
          turnId: "t1",
          createdAt: "2026-12-19T10:00:00.000Z",
          view: "user",
          text: "Look",
          images: [uploaded("ia", "a.png")],
        },
      }),
    );
    expect(screen.getByAltText("a.png")).toHaveAttribute("src", "/api/bots/bot/images/ia");
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:preview-1");
    // A draft image left in the composer is released when the thread closes.
    await act(async () => fireEvent.change(fileInput, { target: { files: [png("b.png")] } }));
    expect(URL.revokeObjectURL).not.toHaveBeenCalledWith("blob:preview-2");
    unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:preview-2");
    expect(imageUploads.remove).toHaveBeenCalledWith("ib");
    vi.mocked(URL.createObjectURL).mockImplementation(() => "blob:preview");
  });

  async function renderWithFailedMessage(images: ReturnType<typeof uploaded>[]) {
    let next = 0;
    const upload = vi.fn(async (file: File) => ({
      ok: true as const,
      image: uploaded(`d${++next}`, file.name),
    }));
    const onDismissPending = vi.fn();
    const failed: PendingBotMessage = {
      requestId: "req",
      text: "the shots",
      images,
      status: "failed",
      error: "network",
    };
    const view = (pending: PendingBotMessage[]) => (
      <BotChatView
        canManageWorkspace
        imageUploads={{ upload, remove: vi.fn() }}
        initialNow="2026-12-19T10:00:00.000Z"
        olderStatus="idle"
        onConfirmCard={vi.fn()}
        onDismissCard={vi.fn()}
        onDismissPending={onDismissPending}
        onLoadOlder={vi.fn()}
        onRetryCardRecord={vi.fn()}
        onSend={vi.fn()}
        state={{ ...initialBotThreadState(page()), pending }}
        workspaceSlug="acme"
      />
    );
    const { rerender } = render(view([failed]));
    const fileInput = document.querySelector<HTMLInputElement>("input[type=file]")!;
    await act(async () =>
      fireEvent.change(fileInput, {
        target: { files: [png("x.png"), png("y.png"), png("z.png")] },
      }),
    );
    const composer = screen.getByRole("textbox", { name: "Message Wallie" });
    fireEvent.change(composer, { target: { value: "draft" } });
    return {
      composer,
      onDismissPending,
      settle: () => rerender(view([])),
      show: (change: Partial<PendingBotMessage>) => rerender(view([{ ...failed, ...change }])),
    };
  }
  const roomWarning = (count: number) =>
    `A message can have up to 4 images. Remove ${count} ${count === 1 ? "image" : "images"} here to edit the message that wasn’t sent.`;

  it("keeps a failed message when its images don't all fit beside the composer's", async () => {
    const { composer, onDismissPending } = await renderWithFailedMessage([
      uploaded("f1", "one.png"),
      uploaded("f2", "two.png"),
      uploaded("f3", "three.png"),
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    // Nothing moves: the failed message, the draft and its images stay as they were.
    expect(onDismissPending).not.toHaveBeenCalled();
    expect(composer).toHaveValue("draft");
    expect(document.querySelectorAll("[data-bot-image]")).toHaveLength(3);
    expect(screen.getByText(roomWarning(2))).toBeInTheDocument();
    // The count follows the composer's images, and the warning goes once they fit.
    fireEvent.click(screen.getByRole("button", { name: "Remove x.png" }));
    expect(screen.getByText(roomWarning(1))).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Remove y.png" }));
    expect(screen.queryByText(/here to edit the message/)).toBeNull();
    // With room for all of them, Edit brings back the text and every image.
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(onDismissPending).toHaveBeenCalledWith("req");
    expect(composer).toHaveValue("draft\n\nthe shots");
    expect(document.querySelectorAll("[data-bot-image]")).toHaveLength(4);
    for (const name of ["one.png", "two.png", "three.png"]) {
      expect(screen.getByRole("button", { name: `Remove ${name}` })).toBeInTheDocument();
    }
  });

  it("drops the room warning once the failed message is sent on retry", async () => {
    const { settle } = await renderWithFailedMessage([
      uploaded("f1", "one.png"),
      uploaded("f2", "two.png"),
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByText(roomWarning(1))).toBeInTheDocument();
    // Retry succeeded: the message is confirmed and no longer waiting here.
    settle();
    expect(screen.queryByText(/here to edit the message/)).toBeNull();
    expect(document.querySelectorAll("[data-bot-image]")).toHaveLength(3);
  });

  it("drops the room warning when Retry starts, and it stays gone if the retry fails", async () => {
    const { show } = await renderWithFailedMessage([
      uploaded("f1", "one.png"),
      uploaded("f2", "two.png"),
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByText(roomWarning(1))).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(screen.queryByText(/here to edit the message/)).toBeNull();
    // Sending again under the same request id, then failing again.
    show({ status: "sending", error: null });
    expect(screen.queryByText(/here to edit the message/)).toBeNull();
    show({});
    expect(screen.queryByText(/here to edit the message/)).toBeNull();
  });

  it("shows a sent message's images as links to the owner-only image route", () => {
    renderComposer({}, [
      {
        id: "m1",
        sequence: 1,
        requestId: "r1",
        turnId: "t1",
        createdAt: "2026-12-19T10:00:00.000Z",
        view: "user",
        text: "What is this?",
        images: [uploaded("57600000-0000-4000-8000-000000000001", "error.png")],
      },
    ]);
    const image = screen.getByAltText("error.png");
    expect(image).toHaveAttribute(
      "src",
      "/api/bots/bot/images/57600000-0000-4000-8000-000000000001",
    );
    expect(image.closest("a")).toHaveAttribute(
      "href",
      "/api/bots/bot/images/57600000-0000-4000-8000-000000000001",
    );
  });
});
