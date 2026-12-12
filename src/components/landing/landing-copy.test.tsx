// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { cleanup, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import { LandingPage } from "@/components/landing/landing-page";
import { scenario } from "@/components/landing/scenario";

afterEach(cleanup);

// Jargon and hedges the landing copy rewrite removed. Each pattern is
// case-insensitive and anchored on word boundaries, so it only matches the
// term itself, never a longer word that happens to contain it.
const bannedTerms: ReadonlyArray<readonly [label: string, pattern: RegExp]> = [
  ["work order", /\bwork[\s-]+orders?\b/i],
  ["WO- identifier", /\bWO[-–]/i],
  ["R0x revision", /\bR0\d/i],
  ["change order", /\bchange[\s-]+orders?\b/i],
  ["receipt", /\breceipts?\b/i],
  ["admission", /\badmissions?\b/i],
  ["plate", /\bplates?\b/i],
  ["handoff", /\bhand-?offs?\b/i],
  ["optional", /\boptional(?:ly)?\b/i],
  ["illustrative", /\billustrative\b/i],
  ["example", /\bexamples?\b/i],
  ["conditional hedge", /\b(?:if|when|where)\s+(?:configured|enabled)\b/i],
];

// Exact strings that may contain a banned term. Keep this list short: an entry
// exempts only an element (or attribute) whose whole text is that string.
const allowedExactCopy = new Set([
  // The Configure chapter draws a sample factory, and its figure caption says
  // so in the house figure style ("Fig. A", "Fig. B"). This is the one place
  // the page may say "example".
  "Fig. B — Example factory",
]);
// The hero legend "Illustration / not to scale" needs no entry: "illustration"
// is a different word from the banned "illustrative".

const scannedAttributes = ["aria-label", "alt", "title"] as const;

function normalize(text: string) {
  return text.replace(/\s+/g, " ").trim();
}

// Text nodes joined with spaces, so adjacent elements never fuse into one word.
// Style and script bodies are code, not copy.
function textOf(root: Node) {
  const parts: string[] = [];
  const walker = root.ownerDocument!.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement?.localName;
    if (parent === "style" || parent === "script") continue;
    parts.push(node.textContent ?? "");
  }
  return normalize(parts.join(" "));
}

// Every string a reader or a screen reader meets under `root`: all text,
// including hidden station panels and the inline SVG's title and description,
// plus labelling attributes.
function copyOf(root: Element) {
  const clone = root.cloneNode(true) as Element;
  for (const element of Array.from(clone.querySelectorAll("*"))) {
    if (allowedExactCopy.has(normalize(element.textContent ?? ""))) element.remove();
  }
  const strings = [textOf(clone)];
  for (const element of [clone, ...Array.from(clone.querySelectorAll("*"))]) {
    for (const name of scannedAttributes) {
      const value = element.getAttribute(name);
      if (value && !allowedExactCopy.has(normalize(value))) strings.push(normalize(value));
    }
  }
  return strings;
}

// The hero drawing is an external file pulled in with <use>, so its labels are
// absent from the rendered DOM. Read the visible labels and any title or
// description straight from the SVG.
function heroDrawingLabels() {
  const svg = readFileSync(join(process.cwd(), "public/factory-tour-cutaway.svg"), "utf8");
  const drawing = new DOMParser().parseFromString(svg, "image/svg+xml");
  expect(drawing.querySelector("parsererror")).toBeNull();
  return Array.from(drawing.querySelectorAll("text, title, desc"))
    .map((element) => textOf(element))
    .filter(Boolean);
}

function scenarioStrings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(scenarioStrings);
  if (value && typeof value === "object") return Object.values(value).flatMap(scenarioStrings);
  return [];
}

function bannedTermsIn(strings: readonly string[]) {
  return strings.flatMap((text) =>
    bannedTerms.flatMap(([label, pattern]) => {
      const match = pattern.exec(text);
      if (!match) return [];
      const context = text.slice(Math.max(0, match.index - 60), match.index + match[0].length + 60);
      return [`${label}: "${match[0]}" in "…${context}…"`];
    }),
  );
}

// Render the page and walk the Run chapter's tour through every state, since
// Build and the live region only render their later copy after a click.
async function everyLandingState() {
  const user = userEvent.setup();
  render(<LandingPage />);
  const snapshots = [copyOf(document.body)];
  const line = within(screen.getByRole("region", { name: scenario.issue.title }));

  for (const name of [
    "Open Plan",
    "Approve plan",
    "Request changes",
    "Approve Build v2",
    "Open Dispatch",
    "Start over",
  ]) {
    await user.click(line.getByRole("button", { name }));
    snapshots.push(copyOf(document.body));
  }
  return snapshots.flat();
}

function wordCount(text: string) {
  return text.split(/\s+/).filter((token) => /[\p{L}\p{N}]/u.test(token)).length;
}

describe("landing copy guard", () => {
  it("keeps banned jargon and hedges out of every state of the page", async () => {
    const pageCopy = await everyLandingState();

    expect(pageCopy.join(" ")).toContain(scenario.issue.feedback);
    expect(pageCopy.join(" ")).toContain("Build v2 is approved.");
    expect(bannedTermsIn(pageCopy)).toEqual([]);
  });

  it("keeps banned jargon and hedges out of the hero drawing", () => {
    const labels = heroDrawingLabels();

    expect(labels).toContain(scenario.issue.id);
    expect(bannedTermsIn(labels)).toEqual([]);
  });

  it("keeps banned jargon and hedges out of the shared scenario", () => {
    const strings = scenarioStrings(scenario);

    expect(strings).toContain(scenario.issue.title);
    expect(bannedTermsIn(strings)).toEqual([]);
  });

  it("allows only the exact Configure caption to say example", () => {
    render(<LandingPage />);

    expect(screen.getByText("Fig. B — Example factory")).toBeInTheDocument();
    expect(screen.getByText("Illustration / not to scale")).toBeInTheDocument();

    const sample = document.createElement("figure");
    sample.innerHTML = "<figcaption><span>Fig. B — Example factory</span></figcaption>";
    expect(bannedTermsIn(copyOf(sample))).toEqual([]);
    for (const caption of ["Fig. B — Example factory, simplified", "An example factory"]) {
      sample.innerHTML = `<figcaption><span>${caption}</span></figcaption>`;
      expect(bannedTermsIn(copyOf(sample)), caption).toHaveLength(1);
    }
    sample.innerHTML = '<span aria-label="Example factory">Acme web app</span>';
    expect(bannedTermsIn(copyOf(sample))).toHaveLength(1);
  });

  it("catches each banned term and spares ordinary copy", () => {
    for (const sample of [
      "Open the work order",
      "Ticket WO-024",
      "Ticket WO–024",
      "Prompt R07",
      "Edit the change order",
      "Read the setup receipt",
      "Admission pins the session",
      "The factory plate",
      "From the handoff",
      "Linear is optional",
      "An illustrative run",
      "For example",
      "Slack posts updates if configured",
      "Merges run when enabled",
      "Auto-approve, if enabled",
    ]) {
      expect(bannedTermsIn([sample]), sample).toHaveLength(1);
    }

    // The Dispatch station will say this once merge on approval ships.
    expect(
      bannedTermsIn([
        "Wallie opens a pull request and merges it when you approve the last stage.",
        "Once you adopt it, new runs use the new prompt.",
        "Illustration / not to scale",
        "The Wallie factory tour",
      ]),
    ).toEqual([]);
  });

  it("keeps the header and hero within 400 words", () => {
    render(<LandingPage />);

    // First paint is the header and the hero: everything in document order
    // before the first chapter, #configure. Chapter ids are the page's stable
    // anchors (the masthead nav links to them), so the boundary survives layout
    // and copy changes. The count is deliberately generous: it includes the
    // hero drawing's accessible title and description and its drawn labels.
    const firstChapter = document.getElementById("configure");
    const hero = screen.getByRole("heading", { level: 1 });
    expect(firstChapter).not.toBeNull();
    expect(hero.compareDocumentPosition(firstChapter!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(firstChapter!.matches("section")).toBe(true);

    const range = document.createRange();
    range.setStartBefore(document.body.firstChild!);
    range.setEndBefore(firstChapter!);
    const firstPaint = [textOf(range.cloneContents()), ...heroDrawingLabels()].join(" ");

    expect(firstPaint).toContain("Self-improving software factory");
    expect(firstPaint).not.toContain("Configure your factory.");
    expect(wordCount(firstPaint)).toBeGreaterThan(20);
    expect(wordCount(firstPaint)).toBeLessThanOrEqual(400);
  });
});
