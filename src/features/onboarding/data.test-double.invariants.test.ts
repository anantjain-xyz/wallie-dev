import { readFileSync } from "node:fs";

import fc from "fast-check";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";

type Body = () => unknown;
type Admin = { rpc: (name: string) => unknown };

/**
 * Compiles data.test.ts against a loader that only looks at the admin client a test would
 * have handed the real one, and returns a way to run a probe on the client of every load.
 */
function loadDoubles() {
  const factories = new Map<string, () => Record<string, Body>>();
  const [tests, setups, teardowns]: Body[][] = [[], [], []];
  let probe: (admin: Admin) => void = () => undefined;
  const load = async () =>
    probe(factories.get("@/lib/supabase/admin")!().createSupabaseAdminClient!() as Admin);
  const it = (_name: string, body: Body) => tests!.push(body);
  const each = (cases: unknown[]) => (_name: string, body: (...row: unknown[]) => unknown) =>
    cases.forEach((row) => tests!.push(() => (Array.isArray(row) ? body(...row) : body(row))));
  const modules: Record<string, object> = {
    "@/features/onboarding/data": { loadWorkspaceOnboardingDataForContext: load },
    vitest: {
      afterEach: (body: Body) => teardowns!.push(body),
      beforeEach: (body: Body) => setups!.push(body),
      describe: (_name: string, body: Body) => body(),
      expect,
      it: Object.assign(it, { each }),
      vi: Object.assign(Object.create(vi) as object, {
        hoisted: (body: Body) => body(),
        mock: (name: string, factory: () => Record<string, Body>) => factories.set(name, factory),
      }),
    },
  };
  const source = readFileSync(new URL("./data.test.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  new Function("require", "exports", outputText)((name: string) => modules[name] ?? {}, {});
  return async (next: typeof probe) => {
    probe = next;
    for (const body of tests!) {
      for (const setup of setups!) await setup();
      // A test stops at its first look at the result, after its load was probed.
      await Promise.resolve()
        .then(body)
        .catch(() => undefined);
      for (const teardown of teardowns!) await teardown();
    }
  };
}

describe("the Supabase double in the onboarding loader's tests", () => {
  // Fix: fcd9c06a (#259)
  it("answers an rpc called on its own client and throws for every other receiver, in every test that loads onboarding data", async () => {
    const eachLoad = loadDoubles();
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(
          "load_workspace_onboarding_sandbox_checks",
          "load_workspace_onboarding_secret_previews",
        ),
        fc.oneof(fc.constantFrom(undefined, null), fc.object(), fc.constant("a copy" as const)),
        async (name, other) => {
          const answers: { detached: string; own: string }[] = [];
          const outcome = (admin: Admin, receiver: unknown) => {
            try {
              return Reflect.apply(admin.rpc, receiver, [name]) ? "answers" : "nothing";
            } catch {
              return "throws";
            }
          };
          await eachLoad((admin) => {
            const detached = outcome(admin, other === "a copy" ? { ...admin } : other);
            answers.push({ detached, own: outcome(admin, admin) });
          });
          expect(answers.length).toBeGreaterThan(5);
          expect(answers).toEqual(answers.map(() => ({ detached: "throws", own: "answers" })));
        },
      ),
      { numRuns: 20 },
    );
  });
});
