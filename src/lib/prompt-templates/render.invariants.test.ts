import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { renderTemplate } from "./render";

/** A template together with the output it must produce, built side by side. */
type Piece = { source: string; expected: string };

// Text without "{" cannot form a tag, alone or next to another piece.
const literal = fc.string({
  unit: fc.constantFrom("a", " ", "\n", "}", "#", "/", "."),
  maxLength: 6,
});

// Values made of template syntax: whole tags, unpaired tags and references to themselves.
const inserted = fc
  .array(
    fc.constantFrom("{{secret}}", "{{#if secret}}", "{{/if}}", "{{first}}", "{{", "$&", "x", "\n"),
    { minLength: 1, maxLength: 4 },
  )
  .map((parts) => parts.join(""));
const conditions = { yes: true, no: false } as const;

const literalPiece = literal.map((text): Piece => ({ source: text, expected: text }));
const join = (pieces: Piece[]): Piece => ({
  source: pieces.map((piece) => piece.source).join(""),
  expected: pieces.map((piece) => piece.expected).join(""),
});
const block = (shown: boolean, body: Piece): Piece => ({
  source: `{{#if ${shown ? "yes" : "no"}}}${body.source}{{/if}}`,
  expected: shown ? body.expected : "",
});

describe("renderTemplate invariants", () => {
  // Fix: fbb271c6 (#307)
  it("inserts every value verbatim, inside or outside a conditional block, even when it contains template syntax", () => {
    const template = fc.record({ first: inserted, second: inserted }).chain((values) => {
      const valuePiece = fc
        .constantFrom("first" as const, "second" as const)
        .map((name): Piece => ({ source: `{{${name}}}`, expected: values[name] }));
      const inline = fc.array(fc.oneof(literalPiece, valuePiece), { maxLength: 4 }).map(join);
      const piece = fc.oneof(
        inline,
        fc.tuple(fc.boolean(), inline).map((args) => block(...args)),
      );
      return fc
        .array(piece, { minLength: 1, maxLength: 5 })
        .map((pieces) => ({ values, ...join(pieces) }));
    });

    fc.assert(
      fc.property(template, ({ values, source, expected }) => {
        const variables = { ...values, ...conditions, secret: "do-not-render" };
        expect(renderTemplate(source, variables)).toBe(expected);
      }),
      { numRuns: 300 },
    );
  });

  // Fix: 595ab79b (#1143)
  it("renders exactly the enabled branches of every well-nested conditional and leaves no conditional tag", () => {
    const { node } = fc.letrec<{ node: Piece }>((tie) => ({
      node: fc.oneof(
        { maxDepth: 4, depthSize: "large" },
        literalPiece,
        fc
          .integer({ min: 0, max: 99 })
          .map((id): Piece => ({ source: `<${id}>`, expected: `<${id}>` })),
        fc
          .tuple(fc.boolean(), fc.array(tie("node"), { minLength: 1, maxLength: 3 }))
          .map(([shown, body]) => block(shown, join(body))),
      ),
    }));

    fc.assert(
      fc.property(fc.array(node, { minLength: 1, maxLength: 4 }).map(join), (template) => {
        const rendered = renderTemplate(template.source, conditions);
        expect(rendered).toBe(template.expected);
        expect(rendered).not.toMatch(/\{\{(?:#if|\/if)/);
      }),
      { numRuns: 300 },
    );
  });

  // The grammar of the pipeline_stages_slug_format constraint.
  const word = fc.string({ unit: fc.constantFrom(..."abyz0189"), minLength: 1, maxLength: 6 });
  const slug = fc.oneof(
    {
      arbitrary: fc.array(word, { minLength: 1, maxLength: 4 }).map((words) => words.join("-")),
      weight: 4,
    },
    // Every plain object inherits a property with this name.
    { arbitrary: fc.constant("constructor"), weight: 1 },
  );

  // Fix: ed4b3a80 (#374)
  it("replaces the artifact placeholder of every valid stage slug, hyphenated or not", () => {
    fc.assert(
      fc.property(slug, literal, (name, value) => {
        const variables = { artifact: { previousStages: { [name]: value } } };
        expect(renderTemplate(`[{{artifact.previousStages.${name}}}]`, variables)).toBe(
          `[${value}]`,
        );
      }),
    );
  });

  // Fix: ed4b3a80 (#374)
  it("evaluates a conditional on the artifact of every valid stage slug, hyphenated or not", () => {
    fc.assert(
      fc.property(slug, fc.boolean(), (name, present) => {
        const variables = { artifact: { previousStages: present ? { [name]: "done" } : {} } };
        const path = `artifact.previousStages.${name}`;
        expect(renderTemplate(`[{{#if ${path}}}ready {{/if}}{{${path}}}]`, variables)).toBe(
          present ? "[ready done]" : "[]",
        );
      }),
      { examples: [["constructor", false]] },
    );
  });
});
