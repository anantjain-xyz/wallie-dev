"use client";

import { useState } from "react";

import { ReferenceSelectionList } from "@/features/factory-definition/named-references";
import { MAX_FACTORY_SKILL_REVISIONS } from "@/lib/factory-skills/contracts";

const options = [
  { id: "screenshot-2", label: "Screenshot · Revision 2", skillId: "screenshot", version: 2 },
  { id: "screenshot-1", label: "Screenshot · Revision 1", skillId: "screenshot", version: 1 },
  { id: "commit-1", label: "Commit · Revision 1", skillId: "commit", version: 1 },
];

/** The skills of a definition that selected Screenshot before Wallie corrected it. */
export function SkillSelectionFixture() {
  const [values, setValues] = useState(["screenshot-1", "commit-1"]);
  return (
    <div className="space-y-3">
      <h2 className="text-sm font-semibold text-foreground">Skills</h2>
      <ReferenceSelectionList
        kind="skills"
        label="Skills"
        addLabel="Add a skill revision"
        empty="No skill revisions selected."
        unavailable="Skill revision unavailable"
        onChange={setValues}
        values={values}
        options={options}
        limit={MAX_FACTORY_SKILL_REVISIONS}
      />
    </div>
  );
}
