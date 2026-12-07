// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createInboxFaviconController } from "./inbox-favicon-controller";

const render = vi.hoisted(() => vi.fn<(label: string) => Promise<string>>());

vi.mock("./inbox-favicon", () => ({
  badgedFaviconSvgDataUrl: (label: string) => `data:image/svg+xml;charset=utf-8,${label}`,
  renderBadgedFaviconDataUrl: render,
}));

const managed = () =>
  document.head.querySelector<HTMLLinkElement>("link[data-wallie-inbox-favicon]");
const hrefs = () =>
  [...document.head.querySelectorAll<HTMLLinkElement>("link")].map((link) =>
    link.getAttribute("href"),
  );

let controllers: ReturnType<typeof createInboxFaviconController>[] = [];

function makeController() {
  const controller = createInboxFaviconController();
  controllers.push(controller);
  return controller;
}

beforeEach(() => {
  render.mockReset();
  render.mockImplementation(async (label) => `data:image/png;base64,${label}`);
  document.head.innerHTML =
    '<link rel="icon" type="image/svg+xml" href="/wallie-mark.svg">' +
    '<link rel="shortcut icon" href="/favicon.ico">' +
    '<link rel="apple-touch-icon" href="/apple-touch-icon.png">' +
    '<link rel="manifest" href="/site.webmanifest">';
});

afterEach(() => {
  for (const controller of controllers) controller.dispose();
  controllers = [];
  document.head.innerHTML = "";
});

describe("Inbox favicon controller", () => {
  it("replaces the static icon links with one managed badge", async () => {
    const controller = makeController();
    await controller.show("3");

    const link = managed();
    expect(link).not.toBeNull();
    expect(link).toHaveAttribute("rel", "icon");
    expect(link).toHaveAttribute("type", "image/png");
    expect(link).toHaveAttribute("href", "data:image/png;base64,3");
    expect(document.head.querySelectorAll("link[data-wallie-inbox-favicon]")).toHaveLength(1);
    expect(document.head.querySelector('link[href="/wallie-mark.svg"]')).toBeNull();
    expect(document.head.querySelector('link[href="/favicon.ico"]')).toBeNull();
    expect(document.head.querySelector('link[href="/apple-touch-icon.png"]')).not.toBeNull();
    expect(document.head.querySelector('link[href="/site.webmanifest"]')).not.toBeNull();
  });

  it("paints the badge synchronously before the PNG rasterization resolves", () => {
    const pending = Promise.withResolvers<string>();
    render.mockReturnValue(pending.promise);
    const controller = makeController();

    void controller.show("3");

    expect(managed()).toHaveAttribute("href", "data:image/svg+xml;charset=utf-8,3");
    expect(managed()).toHaveAttribute("type", "image/svg+xml");

    pending.resolve("data:image/png;base64,3");
  });

  it("updates the managed badge href as the count changes", async () => {
    const controller = makeController();
    await controller.show("3");

    await controller.show("12");

    expect(managed()).toHaveAttribute("href", "data:image/png;base64,12");
    expect(document.head.querySelectorAll("link[data-wallie-inbox-favicon]")).toHaveLength(1);
  });

  it("keeps the managed badge last when a static icon is re-inserted", async () => {
    const controller = makeController();
    await controller.show("3");

    const reinserted = document.createElement("link");
    reinserted.setAttribute("rel", "icon");
    reinserted.setAttribute("href", "/wallie-mark.svg");
    document.head.append(reinserted);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(document.head.querySelector('link[href="/wallie-mark.svg"]')).toBeNull();
    expect(document.head.lastElementChild).toBe(managed());
  });

  it("restores the original icon links in order when cleared", async () => {
    const before = hrefs();
    const controller = makeController();
    await controller.show("9");
    controller.clear();

    expect(managed()).toBeNull();
    expect(hrefs()).toEqual(before);
  });

  it("restores the static icon on dispose", async () => {
    const controller = makeController();
    await controller.show("4");
    controller.dispose();

    expect(managed()).toBeNull();
    expect(document.head.querySelector('link[href="/wallie-mark.svg"]')).not.toBeNull();
    expect(document.head.querySelector('link[href="/favicon.ico"]')).not.toBeNull();
  });

  it("ignores an out-of-order render that finishes after a newer count", async () => {
    const slow = Promise.withResolvers<string>();
    const fast = Promise.withResolvers<string>();
    render.mockImplementation((label) => (label === "1" ? slow.promise : fast.promise));
    const controller = makeController();

    const first = controller.show("1");
    const second = controller.show("2");
    fast.resolve("data:image/png;base64,2");
    await second;
    slow.resolve("data:image/png;base64,1");
    await first;

    expect(managed()).toHaveAttribute("href", "data:image/png;base64,2");
  });

  it("does not reinsert a badge after clearing during a pending render", async () => {
    const pending = Promise.withResolvers<string>();
    render.mockReturnValue(pending.promise);
    const controller = makeController();
    const before = hrefs();

    const showing = controller.show("5");
    controller.clear();
    pending.resolve("data:image/png;base64,5");
    await showing;

    expect(managed()).toBeNull();
    expect(hrefs()).toEqual(before);
  });
});
