// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { SupabaseClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setUpOverlayDom } from "@/components/ui/overlay-dom.fixtures";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import { WorkspaceSecretsPanel } from "@/features/settings/secrets-section";
import {
  loadWorkspaceRunEnvironment,
  renderRunEnvironmentFile,
} from "@/lib/pipeline/run-environment";
import type { WorkspaceSecretPreview } from "@/lib/secrets/contracts";
import { encryptSecretValue } from "@/lib/secrets/crypto";
import type { Database } from "@/lib/supabase/database.types";

setUpOverlayDom();
beforeEach(() => vi.stubEnv("WALLIE_ENCRYPTION_KEY", "0123456789abcdef".repeat(4)));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function preview(key: string): WorkspaceSecretPreview {
  return {
    createdAt: "2026-07-17T12:00:00.000Z",
    createdByMemberId: null,
    id: key,
    key,
    updatedAt: "2026-07-17T12:00:00.000Z",
    valuePreview: "••••5678",
    workspaceId: "workspace-1",
  };
}

function renderPanel(keys: string[], canManage = true) {
  return render(
    <OverlayProvider>
      <WorkspaceSecretsPanel
        canManage={canManage}
        isLoadingSecrets={false}
        secrets={keys.map(preview)}
        setFlashMessage={vi.fn()}
        setSecrets={vi.fn()}
        workspaceId="workspace-1"
      />
    </OverlayProvider>,
  );
}

const space = fc.string({ maxLength: 3, unit: fc.constantFrom(" ", "\t", "\u00a0", "\u3000") });
const padded = (name: fc.Arbitrary<string>) =>
  fc.tuple(space, name, space).map((parts) => parts.join(""));
/** LINEAR_API_KEY in any mix of case, dotless i (whose capital is I) included. */
const linearName = padded(
  fc
    .tuple(
      ...[..."LINEAR_API_KEY"].map((letter) =>
        fc.constantFrom(letter, letter.toLowerCase(), ...(letter === "I" ? ["ı"] : [])),
      ),
    )
    .map((letters) => letters.join("")),
);
const otherName = fc.constantFrom("LINEAR_API_KEYS", "linear_api", "linear api key", "db_url");

describe("workspace secrets panel", () => {
  // Fix: 639867a4 (#937)
  it("never saves a name that trims and upper-cases to LINEAR_API_KEY, by button or by Enter, and still saves every other name", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(
          { arbitrary: linearName.map((name) => ({ linear: true, name })), weight: 3 },
          { arbitrary: padded(otherName).map((name) => ({ linear: false, name })), weight: 1 },
        ),
        fc.constantFrom("button", "Enter"),
        async ({ linear, name }, way) => {
          const saved: string[] = [];
          vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
            const { key } = JSON.parse(String(init.body)) as { key: string };
            saved.push(key);
            return Response.json({ secret: preview(key) });
          });
          cleanup();
          renderPanel([]);
          const field = screen.getByLabelText<HTMLInputElement>("Secret name");
          fireEvent.change(field, { target: { value: name } });
          fireEvent.change(screen.getByLabelText("Secret value"), { target: { value: "s3cret" } });
          await act(async () => {
            if (way === "Enter") fireEvent.submit(field.form!);
            else fireEvent.click(screen.getByRole("button", { name: "Save secret" }));
          });

          expect(saved).toEqual(linear ? [] : [name.trim().toUpperCase()]);
        },
      ),
      { numRuns: 40 },
    );
  });

  const secretKey = fc.oneof(
    fc.constantFrom("PATH", "GITHUB_TOKEN", "OPENAI_API_KEY", "NODE_OPTIONS", "WALLIE_URL", "CI"),
    fc.constantFrom("DATABASE_URL", "PATHS", "MY_GITHUB_TOKEN", "SERVICE-KEY", "1PASSWORD"),
    fc.stringMatching(/^[A-Z][A-Z0-9_]{0,14}$/).filter((key) => key !== "LINEAR_API_KEY"),
  );

  // Fix: 86c67c18 (#1270)
  it("tells every viewer that runs get workspace secrets as environment variables, and marks exactly the saved names a run would not get", async () => {
    await fc.assert(
      fc.asyncProperty(fc.uniqueArray(secretKey, { maxLength: 6, minLength: 1 }), async (keys) => {
        const result = Promise.resolve({
          data: keys.map((key) => ({ encrypted_value: encryptSecretValue("value"), key })),
          error: null,
        });
        const admin = {
          from: () => ({ select: () => ({ eq: () => result }) }),
        } as unknown as SupabaseClient<Database>;
        const environment = await loadWorkspaceRunEnvironment({
          admin,
          workspaceId: "workspace-1",
        });
        const exported = [
          ...renderRunEnvironmentFile(environment).matchAll(/export ([^=]+)=/g),
        ].map(([, name]) => name);

        for (const canManage of [true, false]) {
          cleanup();
          const { container } = renderPanel(keys, canManage);
          const statement = [...container.querySelectorAll("p")].filter((node) =>
            /^Every run .*environment variables/.test(node.textContent!),
          );
          expect(statement, `manage ${canManage}`).toHaveLength(1);
          if (canManage) {
            const rows = [...container.querySelectorAll("li")];
            expect(rows).toHaveLength(keys.length);
            const unmarked = rows
              .filter((row) => !/not passed to runs/.test(row.textContent!))
              .map((row) => row.querySelector("p")!.textContent);
            expect(unmarked.sort()).toEqual(exported.sort());
          }
        }
      }),
      { numRuns: 25 },
    );
  });
});
