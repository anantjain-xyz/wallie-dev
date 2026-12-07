import { describe, expect, it } from "vitest";

import {
  CHECKPOINT_SUMMARY_END,
  CHECKPOINT_SUMMARY_START,
  mergeManagedPrBody,
  renderCanonicalPrBody,
  type CanonicalPrBodyInput,
} from "./canonical-pr-body";

const input: CanonicalPrBodyInput = {
  appOrigin: "https://wallie.dev",
  workspaceSlug: "acme",
  sessionNumber: 12,
  sessionTitle: "Implement [visual] proofs",
  artifactId: "11111111-1111-4111-8111-111111111111",
  stageName: "Build",
  runId: "22222222-2222-4222-8222-222222222222",
  commitSha: "a".repeat(40),
  validation: [{ key: "tests", status: "passed", exitCode: 0 }],
  visualProofs: [
    {
      id: "33333333-3333-4333-8333-333333333333",
      label: "desktop-ready",
      evidenceKey: "e2e/desktop-ready",
      widthPx: 1280,
      heightPx: 900,
      sha256: "b".repeat(64),
    },
  ],
  browserProofs: [
    { id: "44444444-4444-4444-8444-444444444444", kind: "screenshot", label: "Browser screenshot" },
    { id: "55555555-5555-4555-8555-555555555555", kind: "video", label: "Browser recording" },
  ],
};

describe("canonical PR managed body", () => {
  it("renders session, run, visual proof, browser proof, and validation links", () => {
    const body = renderCanonicalPrBody(input);
    expect(body.startsWith(CHECKPOINT_SUMMARY_START)).toBe(true);
    expect(body.endsWith(CHECKPOINT_SUMMARY_END)).toBe(true);
    expect(body).toContain(
      "https://wallie.dev/w/acme/sessions/12?artifact=11111111-1111-4111-8111-111111111111",
    );
    expect(body).toContain("https://wallie.dev/w/acme/runs/22222222-2222-4222-8222-222222222222");
    expect(body).toContain("#visual-proof-33333333-3333-4333-8333-333333333333");
    expect(body).toContain("#browser-screenshot-44444444-4444-4444-8444-444444444444");
    expect(body).toContain("#browser-recording-55555555-5555-4555-8555-555555555555-0");
    expect(body).toContain("`1280×900`");
    expect(body).toContain("| `tests` | passed | 0 |");
    expect(body).toContain("Implement \\[visual\\] proofs");
  });

  it("renders an explicit empty visual proof state instead of fabricating proof", () => {
    const body = renderCanonicalPrBody({ ...input, visualProofs: [], browserProofs: [] });
    expect(body).toContain("_No visual proofs recorded for this checkpoint._");
  });

  it("replaces only the managed block and preserves human description text", () => {
    const existing = `Human notes above\n\n${renderCanonicalPrBody({
      ...input,
      visualProofs: [],
    })}\n\nHuman notes below`;
    const next = mergeManagedPrBody(existing, renderCanonicalPrBody(input));
    expect(next).toContain("Human notes above");
    expect(next).toContain("Human notes below");
    expect(next).toContain("#visual-proof-33333333-3333-4333-8333-333333333333");
    expect(next.match(/wallie:checkpoint-summary:start/g)).toHaveLength(1);
    expect(next.match(/wallie:checkpoint-summary:end/g)).toHaveLength(1);
  });

  it("upgrades the legacy two-line stub and appends to unrelated descriptions", () => {
    const legacy = `Wallie session 22222222-2222-4222-8222-222222222222\n\nAccepted checkpoint: 22222222-2222-4222-8222-222222222222`;
    expect(mergeManagedPrBody(legacy, renderCanonicalPrBody(input))).toBe(
      renderCanonicalPrBody(input),
    );
    expect(mergeManagedPrBody("Hand-written PR body", renderCanonicalPrBody(input))).toBe(
      `Hand-written PR body\n\n${renderCanonicalPrBody(input)}\n`,
    );
    expect(mergeManagedPrBody(null, renderCanonicalPrBody(input))).toBe(
      renderCanonicalPrBody(input),
    );
  });
});
