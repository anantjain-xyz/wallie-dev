import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { renderTemplate, templateVariablePaths, type TemplateVariables } from "./render";

describe("renderTemplate", () => {
  it("replaces simple variables", () => {
    const result = renderTemplate("Hello {{name}}", { name: "World" });
    expect(result).toBe("Hello World");
  });

  it("replaces dot-notation variables", () => {
    const result = renderTemplate("Hello {{user.name}}", {
      user: { name: "Alice" },
    });
    expect(result).toBe("Hello Alice");
  });

  it("replaces multiple variables", () => {
    const result = renderTemplate("{{greeting}} {{name}}!", {
      greeting: "Hi",
      name: "Bob",
    });
    expect(result).toBe("Hi Bob!");
  });

  it("replaces missing variables with empty string", () => {
    const result = renderTemplate("Hello {{name}}", {});
    expect(result).toBe("Hello ");
  });

  it("replaces null variables with empty string", () => {
    const result = renderTemplate("Hello {{name}}", { name: null });
    expect(result).toBe("Hello ");
  });

  it("handles array variables by joining with newlines", () => {
    const result = renderTemplate("Items: {{items}}", {
      items: ["a", "b", "c"],
    });
    expect(result).toBe("Items: a\nb\nc");
  });

  it("handles conditional blocks - truthy", () => {
    const result = renderTemplate("{{#if show}}visible{{/if}}", { show: true });
    expect(result).toBe("visible");
  });

  it("handles conditional blocks - falsy", () => {
    const result = renderTemplate("before{{#if show}}visible{{/if}}after", { show: false });
    expect(result).toBe("beforeafter");
  });

  it("handles conditional blocks with missing variable", () => {
    const result = renderTemplate("before{{#if missing}}visible{{/if}}after", {});
    expect(result).toBe("beforeafter");
  });

  it("handles conditional blocks with empty string", () => {
    const result = renderTemplate("{{#if feedback}}Feedback: {{feedback}}{{/if}}", {
      feedback: "",
    });
    expect(result).toBe("");
  });

  it("handles conditional blocks with content", () => {
    const result = renderTemplate("{{#if feedback}}Feedback: {{feedback}}{{/if}}", {
      feedback: "looks good",
    });
    expect(result).toBe("Feedback: looks good");
  });

  it("handles nested variable resolution inside conditionals", () => {
    const result = renderTemplate("{{#if attempt.feedback}}Previous: {{attempt.feedback}}{{/if}}", {
      attempt: { feedback: "fix the bug" },
    });
    expect(result).toBe("Previous: fix the bug");
  });

  it("resolves hyphenated previous-stage slug paths", () => {
    const result = renderTemplate(
      "{{#if artifact.previousStages.code-review}}## Review\n\n{{artifact.previousStages.code-review}}{{/if}}",
      {
        artifact: { previousStages: { "code-review": "Ship it." } },
      },
    );
    expect(result).toBe("## Review\n\nShip it.");
  });

  it("handles empty array as falsy in conditionals", () => {
    const result = renderTemplate("{{#if items}}has items{{/if}}", { items: [] });
    expect(result).toBe("");
  });

  it("handles numeric zero as truthy", () => {
    const result = renderTemplate("{{count}}", { count: 0 });
    expect(result).toBe("0");
  });

  it("handles complex template with multiple features", () => {
    const template = `# {{session.title}}

{{session.prompt}}

{{#if artifact.productSpec}}## Product Spec

{{artifact.productSpec}}
{{/if}}

{{#if attempt.feedback}}## Feedback

{{attempt.feedback}}
{{/if}}`;

    const result = renderTemplate(template, {
      session: { title: "Add auth", prompt: "Add login flow" },
      artifact: { productSpec: "Users need to log in" },
      attempt: { feedback: "" },
    });

    expect(result).toContain("# Add auth");
    expect(result).toContain("Add login flow");
    expect(result).toContain("Users need to log in");
    expect(result).not.toContain("Feedback");
  });

  it("renders nested conditionals by their matching close tag", () => {
    const template = "A{{#if x}}B{{#if y}}C{{/if}}D{{/if}}E";

    expect(renderTemplate(template, { x: false, y: true })).toBe("AE");
    expect(renderTemplate(template, { x: true, y: false })).toBe("ABDE");
    expect(renderTemplate(template, { x: true, y: true })).toBe("ABCDE");
  });

  it("keeps a lone close tag as literal text", () => {
    expect(renderTemplate("A{{/if}}B{{v}}", { v: "c" })).toBe("A{{/if}}Bc");
  });

  it("keeps an unclosed open tag as literal text and renders the rest", () => {
    expect(renderTemplate("A{{#if x}}B{{v}}", { x: false, v: "c" })).toBe("A{{#if x}}Bc");
  });

  it("matches the innermost open tag when an outer one is never closed", () => {
    const template = "{{#if x}}A{{#if y}}B{{/if}}C";

    expect(renderTemplate(template, { x: false, y: false })).toBe("{{#if x}}AC");
    expect(renderTemplate(template, { x: false, y: true })).toBe("{{#if x}}ABC");
  });

  it("keeps a stray close tag after a complete block as literal text", () => {
    expect(renderTemplate("{{#if x}}A{{/if}}B{{/if}}", { x: false })).toBe("B{{/if}}");
  });

  it("does not re-parse template syntax inside substituted values", () => {
    const variables = {
      x: true,
      v: "{{secret}} {{#if x}}leak{{/if}} {{/if}}",
      secret: "do-not-render",
    };

    expect(renderTemplate("{{#if x}}{{v}}{{/if}}", variables)).toBe(variables.v);
  });

  it("does not join text around a skipped block into a new tag", () => {
    expect(renderTemplate("{{{{#if f}}{{/if}}v}}", { f: false, v: "value" })).toBe("{{v}}");
  });
});

describe("templateVariablePaths", () => {
  it("lists variables and nested conditional heads in source order", () => {
    expect(templateVariablePaths("{{a}}{{#if b}}{{#if c.d}}{{e}}{{/if}}{{/if}}{{f}}")).toEqual([
      "a",
      "b",
      "c.d",
      "e",
      "f",
    ]);
  });

  it("omits unmatched open tags because they render as literal text", () => {
    expect(templateVariablePaths("{{#if a}}{{b}}{{/if}}{{#if c}}{{d}}")).toEqual(["a", "b", "d"]);
  });
});

type TemplateNode =
  | { kind: "text"; text: string }
  | { kind: "variable"; path: string }
  | { kind: "if"; path: string; spacing: string; children: TemplateNode[] };

const variablePaths = ["a", "b", "c", "nested.value", "missing", "nested.missing"] as const;

// Text without "{" cannot form a tag, alone or next to another node.
const textArbitrary = fc.string({
  unit: fc.constantFrom("a", "b", " ", "\n", "}", "#", "/", "i", "f", "."),
  maxLength: 8,
});

const templateTree = fc.letrec<{ node: TemplateNode; nodes: TemplateNode[] }>((tie) => ({
  node: fc.oneof(
    { depthSize: "small", withCrossShrink: true },
    textArbitrary.map((text): TemplateNode => ({ kind: "text", text })),
    fc.constantFrom(...variablePaths).map((path): TemplateNode => ({ kind: "variable", path })),
    fc
      .record({
        path: fc.constantFrom(...variablePaths),
        spacing: fc.constantFrom(" ", "  ", "\t", "\n"),
        children: tie("nodes"),
      })
      .map((block): TemplateNode => ({ kind: "if", ...block })),
  ),
  nodes: fc.array(tie("node"), { maxLength: 4 }),
})).nodes;

const templateSyntax = fc.constantFrom("{{a}}", "{{#if a}}", "{{/if}}", "{{#if b}}x{{/if}}", "{{");

const plainValue = fc.oneof(
  fc.constantFrom(true, false, null, undefined, "", 0, 1, [], ["x", "y"]),
  fc.string({ maxLength: 6 }).filter((value) => !value.includes("{")),
);

const syntaxString = fc
  .array(fc.oneof(templateSyntax, fc.string({ maxLength: 4 })), { minLength: 1, maxLength: 4 })
  .map((parts) => parts.join(""))
  .filter((value) => value !== "");

const syntaxValue = fc.oneof(plainValue, syntaxString);

function variablesArbitrary(value: fc.Arbitrary<unknown>): fc.Arbitrary<TemplateVariables> {
  return fc
    .record({ a: value, b: value, c: value, nestedValue: value })
    .map(({ nestedValue, ...rest }) => ({ ...rest, nested: { value: nestedValue } }));
}

function serialize(nodes: TemplateNode[]): string {
  return nodes
    .map((node) => {
      if (node.kind === "text") return node.text;
      if (node.kind === "variable") return `{{${node.path}}}`;
      return `{{#if${node.spacing}${node.path}}}${serialize(node.children)}{{/if}}`;
    })
    .join("");
}

function lookup(path: string, variables: TemplateVariables): unknown {
  return path
    .split(".")
    .reduce<unknown>(
      (current, part) =>
        current !== null && typeof current === "object"
          ? (current as Record<string, unknown>)[part]
          : undefined,
      variables,
    );
}

function referenceRender(nodes: TemplateNode[], variables: TemplateVariables): string {
  return nodes
    .map((node) => {
      if (node.kind === "text") return node.text;
      const value = lookup(node.path, variables);
      if (node.kind === "variable") {
        if (value === undefined || value === null) return "";
        return Array.isArray(value) ? value.join("\n") : String(value);
      }
      const truthy =
        value !== undefined &&
        value !== null &&
        value !== false &&
        value !== "" &&
        !(Array.isArray(value) && value.length === 0);
      return truthy ? referenceRender(node.children, variables) : "";
    })
    .join("");
}

function referencePaths(nodes: TemplateNode[]): string[] {
  return nodes.flatMap((node) => {
    if (node.kind === "text") return [];
    if (node.kind === "variable") return [node.path];
    return [node.path, ...referencePaths(node.children)];
  });
}

describe("renderTemplate properties", () => {
  it("agrees with a reference interpreter on well-nested templates", () => {
    fc.assert(
      fc.property(templateTree, variablesArbitrary(syntaxValue), (nodes, variables) => {
        expect(renderTemplate(serialize(nodes), variables)).toBe(referenceRender(nodes, variables));
      }),
    );
  });

  it("never leaks conditional tags from well-nested templates", () => {
    fc.assert(
      fc.property(templateTree, variablesArbitrary(plainValue), (nodes, variables) => {
        const rendered = renderTemplate(serialize(nodes), variables);

        expect(rendered).not.toContain("{{#if");
        expect(rendered).not.toContain("{{/if}}");
      }),
    );
  });

  it("inserts values containing template syntax verbatim", () => {
    fc.assert(
      fc.property(syntaxString, (value) => {
        const variables = { a: value, b: "expanded" };

        expect(renderTemplate("<{{a}}>", variables)).toBe(`<${value}>`);
        expect(renderTemplate("<{{#if a}}{{a}}{{/if}}>", variables)).toBe(`<${value}>`);
      }),
    );
  });

  it("lists the same references as the reference parser", () => {
    fc.assert(
      fc.property(templateTree, (nodes) => {
        expect(templateVariablePaths(serialize(nodes))).toEqual(referencePaths(nodes));
      }),
    );
  });
});
