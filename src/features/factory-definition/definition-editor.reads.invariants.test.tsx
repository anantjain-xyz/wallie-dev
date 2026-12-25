// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { cleanup, fireEvent } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { FactoryEditorSnapshot } from "@/lib/factory-definitions/editor-contracts";
import type { SerialFactoryDefinition } from "@/lib/factory-definitions/schema";

import {
  editRules,
  enabledButton,
  factoryServer,
  id,
  openEditor,
  press,
  record,
  reply,
  settle,
  source,
} from "./definition-editor.fixtures";

vi.mock("next/navigation", () => ({
  usePathname: () => "/w/acme/definition",
  useRouter: () => ({ push() {} }),
  useSearchParams: () => new URLSearchParams(),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const page = () => document.body.textContent ?? "";
const rules = (operatingRulesMd: string) => ({ ...source, operatingRulesMd });
const releaseRows = () =>
  [...document.querySelectorAll<HTMLButtonElement>("#revision-history li button")].map((row) => ({
    number: Number(/^Release #(\d+),/.exec(row.getAttribute("aria-label") ?? "")?.[1]),
    current: row.getAttribute("aria-label")?.endsWith(", current"),
    pressed: row.getAttribute("aria-pressed") === "true",
  }));
const setField = (field: string, value: string | number) =>
  fireEvent.change(document.getElementById(field)!, { target: { value } });

describe("definition editor reads", () => {
  // Fix: 8d9f7b58 (#932)
  it("shows a release and a history that ended with that release, whenever activations land between its reads", async () => {
    // A load reads both, and one of them again when they differ. One bit for each of the three
    // reads: whether a release is activated just before it.
    for (let schedule = 0; schedule < 8; schedule += 1) {
      const server = factoryServer();
      let number = 10;
      const activate = () => server.activate(record((number += 1), "revision"));
      activate();
      let reads = 0;
      server.onRead = (read) => {
        if (read === "selection") return;
        expect(reads, "a load makes more reads than the schedules cover").toBeLessThan(3);
        if ((schedule >> reads++) & 1) activate();
      };
      const check = (step: string) => {
        const newest = releaseRows()[0];
        const shown = [...document.querySelectorAll("a")].find(({ textContent }) =>
          /^#\d+ · /.test(textContent ?? ""),
        );
        const release = server.releases.find((row) => row.activationNumber === newest?.number);
        const place = `${step}, schedule ${schedule.toString(2)}`;
        expect(newest?.current ?? true, place).toBe(true);
        expect(shown?.textContent, place).toBe(
          release &&
            `#${release.activationNumber} · ${server.digest(release.revisionId).slice(0, 12)}`,
        );
        return Boolean(release);
      };
      await openEditor();
      const loaded = check("first load");
      // Only a second activation, just before the repeated read, may leave nothing to show.
      if (schedule < 6) expect(loaded).toBe(true);
      reads = 0;
      await press("Reload definition");
      check("reload");
      cleanup();
    }
  });

  // Fix: dbeaa30a (#811)
  it("asks for a review of an edit begun without a draft or release exactly while the pipeline it began from reads differently", async () => {
    const plan = source.stages[0];
    const changes = {
      rules: rules("Changed upstream."),
      model: { ...source, agent: { ...source.agent, model: "gpt-5.6" } },
      sandbox: { ...source, sandboxProvider: "e2b" },
      prompt: { ...source, stages: [{ ...plan, promptTemplateMd: "Plan it again." }] },
      stages: { ...source, stages: [plan, { ...plan, id: id(44), slug: "build", name: "Build" }] },
      repository: { ...source, repository: id(33) },
    } satisfies Record<string, SerialFactoryDefinition>;
    const reversed = Object.fromEntries(Object.entries(source).reverse()) as typeof source;
    const upstream = fc.constantFrom<{ source: SerialFactoryDefinition; name: string }>(
      { source, name: "Delivery" },
      { source: reversed, name: "Delivery" },
      { source, name: "Renamed" },
      ...Object.values(changes).map((source) => ({ source, name: "Delivery" })),
    );
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...Object.values(changes)),
        fc.array(upstream, { maxLength: 3 }),
        fc.boolean(),
        async (changed, more, json) => {
          const server = factoryServer();
          const pipeline = (source: SerialFactoryDefinition, name: string) => {
            server.snapshot = {
              ...server.snapshot,
              baseline: { source },
              pipeline: { id: id(2), name, liveName: name, archivedStages: [] },
            } satisfies FactoryEditorSnapshot;
          };
          pipeline(source, "Delivery");
          await openEditor();
          if (json) {
            await press("JSON source");
            const text = JSON.stringify(rules("Mine."));
            fireEvent.change(document.querySelector("textarea")!, { target: { value: text } });
          } else editRules("Mine.");
          for (const now of [
            { source: reversed, name: "Delivery" },
            { source: changed, name: "Delivery" },
            ...more,
          ]) {
            pipeline(now.source, now.name);
            await press("Reload definition");
            const same =
              now.name === "Delivery" && (now.source === source || now.source === reversed);
            expect(page().includes("Review draft changes"), JSON.stringify(now)).toBe(!same);
            expect(Boolean(enabledButton("Save draft"))).toBe(same);
          }
          cleanup();
        },
      ),
      { numRuns: 6 },
    );
  });

  // Fix: dbeaa30a (#811)
  it("selects the release asked for last, whatever order links, history picks, reloads and their answers come in", async () => {
    const step = fc.oneof(
      { weight: 3, arbitrary: fc.record({ link: fc.constantFrom(1, 2, 3, null) }) },
      { weight: 3, arbitrary: fc.record({ pick: fc.constantFrom(1, 2, 3) }) },
      { weight: 1, arbitrary: fc.constant({ reload: true as const }) },
      { weight: 2, arbitrary: fc.record({ answer: fc.nat({ max: 5 }) }) },
    );
    type Step = typeof step extends fc.Arbitrary<infer Value> ? Value : never;
    // Release 3 repeats the revision of release 1.
    const revisions = [5, 6, 5];
    const play = async (steps: Step[], order: number[]) => {
      const server = factoryServer();
      for (const number of revisions) server.activate(record(number, "revision"));
      const held: (() => void)[] = [];
      const answer = async (index: number) => {
        held.splice(index % held.length, 1)[0]?.();
        await settle();
      };
      const { update } = await openEditor();
      server.onRead = () => new Promise<void>((resolve) => held.push(resolve));
      let asked: number | null = null;
      let linked: number | null = null;
      for (const step of steps) {
        if ("link" in step) {
          update({
            selection: step.link
              ? { revision: id(revisions[step.link - 1]), activation: step.link }
              : null,
          });
          await settle();
          // The same link again asks for nothing.
          if (step.link !== linked) asked = linked = step.link;
        } else if ("pick" in step) {
          if (await press(new RegExp(`^Release #${step.pick},`))) asked = step.pick;
        } else if ("reload" in step) await press("Reload definition");
        else if (held.length) await answer(step.answer);
      }
      for (let turn = 0; held.length; turn += 1) await answer(order[turn % order.length]);
      expect(
        releaseRows().filter(({ pressed }) => pressed),
        JSON.stringify(steps),
      ).toMatchObject(asked === null ? [] : [{ number: asked }]);
      cleanup();
    };
    await fc.assert(
      fc.asyncProperty(
        fc.array(step, { minLength: 2, maxLength: 6 }),
        fc.array(fc.nat({ max: 5 }), { minLength: 1, maxLength: 4 }),
        play,
      ),
      {
        numRuns: 12,
        examples: [
          // The older answer comes last: a link then a pick, and a pick then a link.
          [
            [{ link: 2 }, { pick: 1 }],
            [1, 0],
          ],
          [
            [{ pick: 1 }, { link: 2 }],
            [1, 0],
          ],
          // A link followed while a reload reads the definition, then while it rereads the release.
          [[{ link: 1 }, { answer: 0 }, { reload: true }, { link: 2 }], [0]],
          [
            [
              { link: 1 },
              { answer: 0 },
              { reload: true },
              { answer: 0 },
              { answer: 0 },
              { link: 2 },
            ],
            [1, 0],
          ],
        ],
      },
    );
  });

  // Fix: dbeaa30a (#811)
  it("shows no validated preview after any request for it found that the definition changed", async () => {
    const operations = [
      { label: "Save draft", json: false },
      { label: "Save draft", json: true },
      { label: "Validate and preview", json: false },
      { label: "Validate and preview", json: true },
      { label: "Structured", json: true },
    ];
    for (const { label, json } of operations) {
      const server = factoryServer();
      server.activate(record(5, "revision"));
      server.saveDraft(record(6, "draft"));
      await openEditor();
      if (json) {
        await press("JSON source");
        const text = JSON.stringify(rules("Mine."));
        fireEvent.change(document.querySelector("textarea")!, { target: { value: text } });
      } else editRules("Mine.");
      await press("Validate and preview");
      expect(page(), label).toContain("Validated edit");
      server.saveDraft(record(8, "draft", rules("Theirs.")));
      server.onWrite = () => reply({ error: "The draft changed." }, 409);
      expect(await press(label)).toBe(true);
      expect(enabledButton("Load latest for review"), label).toBeDefined();
      expect(page(), `${label}${json ? " from JSON" : ""}`).not.toContain("Validated edit");
      cleanup();
    }
  });

  // Fix: dbeaa30a (#811)
  it("saves another operator's change to every field this editor left alone, after its edits are applied to the latest draft", async () => {
    const owner = fc.constantFrom("mine" as const, "theirs" as const, null);
    await fc.assert(
      fc.asyncProperty(
        fc
          .tuple(owner, owner, owner)
          .filter((owners) => owners.includes("mine") && owners.includes("theirs")),
        async ([rulesOwner, modelOwner, retriesOwner]) => {
          const edited = (by: "mine" | "theirs", both = false) => {
            const changed = (field: typeof rulesOwner) => (both ? field !== null : field === by);
            const from = (field: typeof rulesOwner) => (both ? field : by);
            return {
              ...source,
              operatingRulesMd: changed(rulesOwner) ? `Rules: ${from(rulesOwner)}` : "",
              agent: {
                ...source.agent,
                model: changed(modelOwner) ? `gpt-${from(modelOwner)}` : "gpt-5.5",
                maxRetries: changed(retriesOwner) ? (from(retriesOwner) === "mine" ? 1 : 2) : 3,
              },
            };
          };
          const server = factoryServer();
          server.activate(record(5, "revision"));
          server.saveDraft(record(6, "draft"));
          await openEditor();
          const mine = edited("mine");
          editRules(mine.operatingRulesMd);
          setField("definition-field-agent-model", mine.agent.model);
          setField("definition-field-agent-maxRetries", mine.agent.maxRetries);
          server.saveDraft(record(8, "draft", edited("theirs")));
          await press("Reload definition");
          expect(await press("Apply choices to editor")).toBe(true);
          expect(await press("Save draft")).toBe(true);
          expect(server.writes).toMatchObject([
            { expectedDraftId: id(8), source: { value: edited("mine", true) } },
          ]);
          cleanup();
        },
      ),
      { numRuns: 6 },
    );
  });

  // Fix: 14bdb171 (#976)
  it("links Review execution grants to the grants section of the Access page, for every factory and definition", async () => {
    const access = readFileSync("src/app/w/[workspaceSlug]/(app)/governance/page.tsx", "utf8");
    await fc.assert(
      fc.asyncProperty(
        fc.option(fc.integer({ min: 20, max: 90 }), { nil: undefined }),
        fc.stringMatching(/^[a-z]{2,8}(-[a-z0-9]{1,6})?$/),
        fc.option(fc.integer({ min: 1, max: 9 }), { nil: undefined }),
        async (factory, workspaceSlug, version) => {
          const server = factoryServer();
          const definition = version
            ? { ...source, executionGrant: { id: id(60), version } }
            : source;
          server.activate(record(5, "revision", definition));
          await openEditor({ workspaceSlug, factoryId: factory ? id(factory) : undefined });
          const links = [...document.querySelectorAll("a")].filter(({ textContent }) =>
            /execution grants/i.test(textContent ?? ""),
          );
          expect(links).toHaveLength(1);
          const { pathname, searchParams, hash } = new URL(links[0].href);
          expect(pathname).toBe(`/w/${workspaceSlug}/governance`);
          expect(searchParams.get("factory")).toBe(factory ? id(factory) : null);
          expect(hash).not.toBe("");
          // The section with that anchor is the one that lists the grants.
          const section = access.slice(access.indexOf(`id="${hash.slice(1)}"`));
          expect(/title="([^"]+)"/.exec(section)?.[1]).toBe("Execution grants");
          cleanup();
        },
      ),
      { numRuns: 6 },
    );
  });
});
