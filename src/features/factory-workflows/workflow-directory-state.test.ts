import { describe, expect, it } from "vitest";

import {
  workflowCardPublishBlockers,
  workflowDirectoryAvailability,
  workflowDirectoryEmptyMessage,
  workflowNextStep,
  workflowStartingPoints,
  workflowStatusLabel,
  workflowTemplateBlocker,
  workflowTemplateLabel,
  workflowTemplateSummary,
} from "./workflow-directory-state";

describe("workflow directory availability", () => {
  it.each([
    [undefined, true, false, false, "Publish a draft"],
    ["definition_changed", true, false, false, "Update and save the draft"],
    ["unavailable", true, false, false, "current factory setup"],
    ["eligible", false, false, false, "workspace’s default factory"],
    ["eligible", true, true, false, "Finish workspace setup"],
    ["eligible", true, false, true, "Available in New session"],
  ] as const)(
    "reports %s (default=%s, setup required=%s)",
    (intake, isDefault, setupRequired, canLaunch, copy) => {
      const result = workflowDirectoryAvailability(intake, { isDefault, setupRequired });
      expect(result.canLaunch).toBe(canLaunch);
      expect(result.message).toContain(copy);
    },
  );

  it("uses the template’s human label and revision", () => {
    expect(workflowTemplateLabel({ id: "scoped-fix", version: 1 })).toBe("Scoped fix · v1");
    expect(workflowTemplateLabel(null)).toBe("Blank workflow");
  });

  it("explains what a template does before someone opens it", () => {
    expect(workflowTemplateSummary({ id: "product-delivery", version: 1 })).toContain(
      "Approve a specification",
    );
    expect(workflowTemplateSummary(null)).toContain("custom sequence");
  });
});

describe("workflow card publish blockers", () => {
  it("keeps a published workflow on its launch status", () => {
    expect(
      workflowCardPublishBlockers({
        published: true,
        draftSaved: true,
        runtimeMessages: ["Pin a delivery policy revision with required validation evidence."],
      }),
    ).toEqual([]);
  });

  it("asks for a saved draft and still shows factory setup blockers", () => {
    expect(
      workflowCardPublishBlockers({
        published: false,
        draftSaved: false,
        runtimeMessages: ["Configure exactly one specification stage in the factory definition."],
        graphMessages: ["Choose an agent prompt for triage.route"],
      }),
    ).toEqual([
      "Save a draft before publishing.",
      "Configure exactly one specification stage in the factory definition.",
    ]);
  });

  it("collapses a long list of graph gaps into one next step", () => {
    expect(
      workflowCardPublishBlockers({
        published: false,
        draftSaved: true,
        runtimeMessages: ["Select an execution grant instead of Use session creator."],
        graphMessages: [
          "Choose an agent prompt for triage.route",
          "Choose a Foreman-capable execution profile for triage.route",
          "Choose an agent prompt for work.implementation",
        ],
      }),
    ).toEqual([
      "Select an execution grant instead of Use session creator.",
      "Open the draft to resolve its publishing blockers.",
    ]);
  });

  it("uses the same summary for scope and grant blockers", () => {
    expect(
      workflowCardPublishBlockers({
        published: false,
        draftSaved: true,
        graphMessages: [
          "Match the scope approval to the specification stage’s approvers.",
          "Choose a declared execution grant for work.implementation.",
          "Choose a declared execution grant for work.review.",
        ],
      }),
    ).toEqual(["Open the draft to resolve its publishing blockers."]);
  });
});

describe("empty workflow directory pages", () => {
  it.each([
    [{}, "No workflows in this factory yet."],
    [{ q: "release" }, "No workflows match that name in this factory."],
    [{ after: "cursor" }, "No more workflows."],
    [{ q: "release", after: "cursor" }, "No more workflows."],
  ] as const)("describes empty results for %j", (query, message) => {
    expect(workflowDirectoryEmptyMessage(query)).toBe(message);
  });
});

describe("workflow creation prerequisites", () => {
  it("explains what is missing without applying code-policy requirements to incident analysis", () => {
    const unconfigured = { state: "missing-references" } as const;
    const configured = {
      state: "configured",
      canDraftProductScope: false,
      hasRequiredEvidence: false,
    } as const;

    expect(workflowTemplateBlocker({ state: "no-definition" })).toContain("before editing");
    expect(workflowTemplateBlocker(unconfigured)).toBeNull();
    expect(workflowTemplateBlocker(unconfigured, "incident-analysis")).toContain("execution grant");
    expect(workflowTemplateBlocker(configured, "product-delivery")).toBeNull();
    expect(workflowTemplateBlocker({ state: "no-definition" }, "product-delivery")).toBeNull();
    expect(workflowTemplateBlocker(configured, "scoped-fix")).toContain("validation evidence");
    expect(workflowTemplateBlocker(configured, "incident-analysis")).toBeNull();
  });
});

describe("workflow directory rows", () => {
  const launch = { canLaunch: true, message: "Available in New session." };
  const blocked = {
    canLaunch: false,
    message: "The factory definition changed. Update and save the draft, then publish it again.",
  };
  const published = { draftRevision: 3, number: 2 };

  it("names one status per row", () => {
    expect(workflowStatusLabel(published, 4)).toBe("Published v2");
    expect(workflowStatusLabel(null, 1)).toBe("Draft 1");
    expect(workflowStatusLabel(null, null)).toBe("Not saved yet");
  });

  it("says a newer saved draft is not published yet", () => {
    const common = { template: null, publishBlockers: [] };
    expect(
      workflowNextStep({
        ...common,
        publication: published,
        draftRevision: 4,
        availability: launch,
      }),
    ).toEqual({
      tone: "default",
      text: "Available in New session. Draft 4 is saved but not published yet.",
    });
    expect(
      workflowNextStep({
        ...common,
        publication: published,
        draftRevision: 3,
        availability: launch,
      }).text,
    ).toBe("Available in New session.");
    expect(
      workflowNextStep({
        ...common,
        publication: published,
        draftRevision: 3,
        availability: blocked,
      }),
    ).toEqual({
      tone: "warning",
      text: "Can’t start sessions: the factory definition changed. Update and save the draft, then publish it again.",
    });
  });

  it("names what to finish before an unpublished draft can be published", () => {
    const draft = { publication: null, availability: blocked };
    expect(
      workflowNextStep({ ...draft, draftRevision: null, template: null, publishBlockers: [] }).text,
    ).toBe("Open the draft, add its steps and save it. Then it can be published.");
    expect(
      workflowNextStep({
        ...draft,
        draftRevision: null,
        template: { id: "incident-analysis", version: 1 },
        publishBlockers: ["Save a draft before publishing."],
      }).text,
    ).toContain("choose the template roles");
    expect(
      workflowNextStep({
        ...draft,
        draftRevision: 1,
        template: { id: "product-delivery", version: 1 },
        publishBlockers: ["Select an execution grant instead of Use session creator."],
      }).text,
    ).toBe("Before publishing: Select an execution grant instead of Use session creator.");
    expect(
      workflowNextStep({ ...draft, draftRevision: 2, template: null, publishBlockers: [] }).text,
    ).toBe("Draft 2 is saved. Open it to publish.");
  });

  it("says only Product delivery can be edited before the first release", () => {
    const unsaved = { publication: null, draftRevision: null, availability: blocked };
    expect(
      workflowNextStep({ ...unsaved, template: null, publishBlockers: [], released: false }),
    ).toEqual({ tone: "warning", text: "Opens for editing after the first release." });
    expect(
      workflowNextStep({
        ...unsaved,
        template: { id: "scoped-fix", version: 1 },
        publishBlockers: [],
        released: false,
      }).text,
    ).toBe("Opens for editing after the first release.");
    expect(
      workflowNextStep({
        ...unsaved,
        template: { id: "product-delivery", version: 1 },
        publishBlockers: [],
        released: false,
      }).text,
    ).toBe("Open the draft, check its steps and save it. Then it can be published.");
  });

  it("lists the four starting points and which can be drafted before the first release", () => {
    expect(
      workflowStartingPoints({ state: "no-definition" }).map(({ label, note }) => [
        label,
        note?.tone,
      ]),
    ).toEqual([
      ["Product delivery", "muted"],
      ["Scoped fix", "warning"],
      ["Incident analysis", "warning"],
      ["Blank workflow", "warning"],
    ]);
    const configured = {
      state: "configured",
      canDraftProductScope: true,
      hasRequiredEvidence: false,
    } as const;
    expect(workflowStartingPoints(configured).map(({ note }) => note?.text ?? null)).toEqual([
      null,
      "Needs a delivery policy that requires validation evidence.",
      null,
      null,
    ]);
  });
});
