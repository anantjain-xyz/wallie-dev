import type { BotColor, BotLook } from "@/lib/bots/appearance";

export type BotCreateTemplateId = "review" | "release" | "standup" | "detective" | "blank";

export type BotCreateTemplate = {
  id: BotCreateTemplateId;
  /** The chip's text; the blank template's name field stays empty. */
  label: string;
  name: string;
  job: string;
  look: BotLook;
  color: BotColor;
  instructions: string;
};

/**
 * Starting points in New bot. Choosing one fills in the whole draft, which the member then
 * edits; the first is applied when the dialog opens.
 */
export const BOT_CREATE_TEMPLATES: readonly BotCreateTemplate[] = [
  {
    id: "review",
    label: "Review buddy",
    name: "Review buddy",
    job: "Briefs me on anything waiting for my review",
    look: "scout",
    color: "indigo",
    instructions:
      "When something is waiting for my review, lead with what changed since the last version and anything risky.\nKeep it under five bullets. End with the decision I need to make.",
  },
  {
    id: "release",
    label: "Release watcher",
    name: "Release watcher",
    job: "Watches release sessions and flags blockers",
    look: "sparky",
    color: "orange",
    instructions:
      "Watch sessions whose title starts with “Release”. Lead with anything blocked or failed.\nBe terse: one line per session.",
  },
  {
    id: "standup",
    label: "Standup writer",
    name: "Standup writer",
    job: "Writes my standup from yesterday’s sessions",
    look: "dot",
    color: "teal",
    instructions:
      "Write my standup as three short sections: Done, Doing, Blocked. Plain language, no session jargon.",
  },
  {
    id: "detective",
    label: "Failure detective",
    name: "Failure detective",
    job: "Explains failed runs and what to try next",
    look: "visor",
    color: "pink",
    instructions:
      "When a run fails, read its runs and conversation, then explain the cause in two sentences and suggest one next step.",
  },
  {
    id: "blank",
    label: "Blank",
    name: "",
    job: "",
    look: "boxy",
    color: "sky",
    instructions: "",
  },
];
