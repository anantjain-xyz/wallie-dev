// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { useBotThreadWheel } from "./bot-thread-wheel";

afterEach(cleanup);

function Shell() {
  const ref = useRef<HTMLDivElement>(null);
  useBotThreadWheel(ref);
  return (
    <>
      <div data-app-shell="">
        <header data-testid="top-bar" />
        <div data-testid="thread" ref={ref}>
          <p data-testid="message" />
        </div>
        <textarea data-testid="draft" style={{ overflowY: "auto" }} />
      </div>
      <div data-testid="dialog" />
    </>
  );
}

function size(element: HTMLElement, scrollHeight: number, clientHeight: number) {
  Object.defineProperty(element, "scrollHeight", { configurable: true, value: scrollHeight });
  Object.defineProperty(element, "clientHeight", { configurable: true, value: clientHeight });
}

describe("useBotThreadWheel", () => {
  it("scrolls the thread from the rest of the app shell", () => {
    render(<Shell />);
    const thread = screen.getByTestId("thread");
    size(thread, 2_000, 500);
    fireEvent.wheel(screen.getByTestId("top-bar"), { deltaY: 120 });
    expect(thread.scrollTop).toBe(120);
    fireEvent.wheel(screen.getByTestId("draft"), { deltaY: -20 });
    expect(thread.scrollTop).toBe(100);
    fireEvent.wheel(screen.getByTestId("top-bar"), { deltaMode: 1, deltaY: 3 });
    expect(thread.scrollTop).toBe(160);
  });

  it("leaves the thread's own wheel, a long draft, dialogs and zooming alone", () => {
    render(<Shell />);
    const thread = screen.getByTestId("thread");
    size(thread, 2_000, 500);
    size(screen.getByTestId("draft"), 400, 100);
    fireEvent.wheel(screen.getByTestId("message"), { deltaY: 120 });
    fireEvent.wheel(screen.getByTestId("draft"), { deltaY: 120 });
    fireEvent.wheel(screen.getByTestId("dialog"), { deltaY: 120 });
    fireEvent.wheel(screen.getByTestId("top-bar"), { ctrlKey: true, deltaY: 120 });
    expect(thread.scrollTop).toBe(0);
  });
});
