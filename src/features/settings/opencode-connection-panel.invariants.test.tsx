// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OpenCodeConnectionPanel } from "@/features/settings/opencode-connection-panel";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const providerText = fc.constantFrom(
  "openai",
  "openrouter",
  " openrouter ",
  "opencode-go",
  "a",
  "",
);
const model = fc.constantFrom(undefined, "openrouter/acme/one", "openai/gpt-5.5", "opencode/zen");
const step = fc.oneof(
  fc.record({ kind: fc.constant("provider" as const), text: providerText }),
  fc.record({ kind: fc.constant("model" as const), model }),
  fc.record({ kind: fc.constant("key" as const), text: fc.constantFrom("k", " k ") }),
  fc.record({ kind: fc.constant("save" as const), ok: fc.boolean() }),
);

describe("OpenCode provider keys", () => {
  // Fix: be866a24 (#817)
  it("are saved only for the provider they were typed for, through every order of provider, model, key and save steps", async () => {
    let saves = 0;
    await fc.assert(
      fc.asyncProperty(
        model,
        fc.array(step, { minLength: 2, maxLength: 12 }),
        async (first, steps) => {
          cleanup();
          const sent: { credential: string; provider: string }[] = [];
          let ok = true;
          const checkedAt = new Date().toISOString();
          vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
            if (init?.method !== "PUT") return Response.json({ checkedAt, connected: false });
            const providerId = decodeURIComponent(url.split("/").at(-1)!);
            const { credential } = JSON.parse(String(init.body)) as { credential: string };
            sent.push({ credential, provider: providerId });
            return ok
              ? Response.json({
                  checkedAt,
                  providerId,
                  providers: [{ providerId, updatedAt: checkedAt }],
                })
              : Response.json({ error: "Failed." }, { status: 500 });
          });
          const panel = (selectedModel: string | undefined) => (
            <OpenCodeConnectionPanel
              initialStatus={{ checkedAt, connected: false }}
              selectedModel={selectedModel}
            />
          );
          const { rerender } = render(panel(first));
          const key = () => screen.getByLabelText<HTMLInputElement>("Provider API key");
          const provider = () => document.querySelector<HTMLInputElement>('[name="providerId"]')!;
          const typedFor = new Map<string, string>();
          for (const [index, next] of steps.entries()) {
            const before = provider().value.trim();
            if (next.kind === "provider") {
              fireEvent.change(provider(), { target: { value: next.text } });
            } else if (next.kind === "model") {
              rerender(panel(next.model));
            } else if (next.kind === "key") {
              const credential = `${next.text}${index}`;
              typedFor.set(credential, before);
              fireEvent.change(key(), { target: { value: credential } });
            } else {
              ok = next.ok;
              await act(async () => {
                fireEvent.submit(key().closest("form")!);
                await new Promise((resolve) => setImmediate(resolve));
              });
            }
            if (provider().value.trim() !== before) expect(key()).toHaveValue("");
          }
          expect(sent.map(({ credential }) => typedFor.get(credential))).toEqual(
            sent.map(({ provider }) => provider),
          );
          saves += sent.length;
          cleanup();
        },
      ),
      {
        examples: [
          [
            undefined,
            [
              { kind: "provider", text: "openai" },
              { kind: "key", text: "k" },
              { kind: "provider", text: "openrouter" },
              { kind: "save", ok: true },
            ],
          ],
          [
            "openai/gpt-5.5",
            [
              { kind: "key", text: "k" },
              { kind: "save", ok: true },
            ],
          ],
        ],
        numRuns: 30,
      },
    );
    expect(saves).toBeGreaterThan(0);
  });
});
