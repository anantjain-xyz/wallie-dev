"use client";

import { useEffect, useReducer, useRef, useState } from "react";

import { botJobProblem, normalizeBotJob, type BotColor, type BotLook } from "@/lib/bots/appearance";

import { renameBotFromClient, updateBotProfileFromClient } from "./bot-management-client";
import {
  botManagementErrorCopy,
  botNameProblem,
  normalizeBotName,
  type BotManagementErrorCode,
} from "./bot-management-contracts";
import type { BotSummary } from "./bot-thread-contracts";

/** The profile fields the Details panel saves on their own: the name, the job, and the look with its colour. */
export type BotProfileField = "name" | "job" | "appearance";

export type BotProfileFieldStatus =
  | { phase: "idle" }
  | { phase: "saving" }
  | { phase: "saved" }
  | { phase: "failed"; error: BotManagementErrorCode };

export type BotProfileState = {
  /** The name and job fields; they start as the bot's own and save when the member leaves them. */
  name: string;
  job: string;
  /**
   * The member typed in the field and that text is not stored yet. Only an
   * edited field is saved, and only an unedited one follows the bot when its
   * name or job changes elsewhere (another tab, a refreshed thread).
   */
  edited: { name: boolean; job: boolean };
  /** The member left the name field empty: say so (an empty name is only flagged once tried). */
  nameTried: boolean;
  status: Record<BotProfileField, BotProfileFieldStatus>;
};

export type BotProfileAction =
  | { type: "edited"; field: "name" | "job"; text: string }
  | { type: "name-tried" }
  | { type: "reset"; field: "name" | "job"; text: string }
  | { type: "bot-changed"; name: string; job: string }
  | { type: "appearance-chosen" }
  | { type: "save-started"; field: BotProfileField }
  | { type: "save-succeeded"; field: BotProfileField; text?: string }
  | { type: "save-failed"; field: BotProfileField; error: BotManagementErrorCode };

const IDLE: BotProfileFieldStatus = { phase: "idle" };

export function initialBotProfileState(bot: Pick<BotSummary, "name" | "job">): BotProfileState {
  return {
    name: bot.name,
    job: bot.job,
    edited: { name: false, job: false },
    nameTried: false,
    status: { name: IDLE, job: IDLE, appearance: IDLE },
  };
}

export function botProfileReducer(
  state: BotProfileState,
  action: BotProfileAction,
): BotProfileState {
  const status = (field: BotProfileField, next: BotProfileFieldStatus) => ({
    ...state.status,
    [field]: next,
  });
  const edited = (field: "name" | "job", value: boolean) => ({ ...state.edited, [field]: value });
  switch (action.type) {
    case "edited":
      return {
        ...state,
        [action.field]: action.text,
        edited: edited(action.field, true),
        nameTried: action.field === "name" ? false : state.nameTried,
        status: status(action.field, IDLE),
      };
    case "name-tried":
      return { ...state, nameTried: true };
    case "reset":
      return { ...state, [action.field]: action.text, edited: edited(action.field, false) };
    case "bot-changed":
      return {
        ...state,
        name: state.edited.name ? state.name : action.name,
        job: state.edited.job ? state.job : action.job,
      };
    case "appearance-chosen":
      return { ...state, status: status("appearance", IDLE) };
    case "save-started":
      return { ...state, status: status(action.field, { phase: "saving" }) };
    case "save-succeeded": {
      // The stored text replaces the field only if the member has not typed since.
      const next = { ...state, status: status(action.field, { phase: "saved" }) };
      if (action.field !== "appearance" && action.text !== undefined) {
        next[action.field] = action.text;
        next.edited = edited(action.field, false);
      }
      return next;
    }
    case "save-failed":
      return { ...state, status: status(action.field, { phase: "failed", error: action.error }) };
  }
}

/** The profile change the rest of the page shows once the server stored it (or, for the look, at once). */
export type BotProfileChange = Partial<Pick<BotSummary, "name" | "job" | "look" | "color">>;

/**
 * Saves the Details panel's profile one field at a time, as the member leaves a field or picks
 * a look or colour; nothing waits for a Save button. The name goes through `rename_bot`'s rules,
 * the job, look and colour through `PATCH /api/bots/<botId>`. A look or colour shows at once and
 * goes back if the server refuses it; picks made while one is saving are sent together after it.
 */
export function useBotProfileEditor({
  announce,
  bot,
  onBotChanged,
}: {
  announce: (message: string) => void;
  bot: BotSummary;
  onBotChanged: (change: BotProfileChange) => void;
}) {
  const [state, dispatch] = useReducer(botProfileReducer, bot, initialBotProfileState);
  // The name or job changed somewhere else: a field the member has not edited
  // shows the new one, so leaving it (or closing the panel) cannot put the old back.
  const [seen, setSeen] = useState({ name: bot.name, job: bot.job });
  if (seen.name !== bot.name || seen.job !== bot.job) {
    setSeen({ name: bot.name, job: bot.job });
    dispatch({ type: "bot-changed", name: bot.name, job: bot.job });
  }
  const stateRef = useRef(state);
  const botRef = useRef(bot);
  const changedRef = useRef(onBotChanged);
  const announceRef = useRef(announce);
  useEffect(() => {
    stateRef.current = state;
    botRef.current = bot;
    changedRef.current = onBotChanged;
    announceRef.current = announce;
  });
  // One save at a time per field: a second leave while the first is saving runs after it.
  const queues = useRef<Record<BotProfileField, Promise<void>>>({
    name: Promise.resolve(),
    job: Promise.resolve(),
    appearance: Promise.resolve(),
  });
  const enqueue = (field: BotProfileField, run: () => Promise<void>) => {
    queues.current[field] = queues.current[field].then(run);
    return queues.current[field];
  };
  // The look and colour the server last confirmed, and what the member wants now.
  const confirmed = useRef({ look: bot.look, color: bot.color });
  const wanted = useRef({ look: bot.look, color: bot.color });
  // Appearance saves queued or running. While there are none, a look or colour
  // that arrives with the bot was stored somewhere else: both follow it, so a
  // pick back to what this panel opened with is still sent.
  const appearanceSaves = useRef(0);
  useEffect(() => {
    if (appearanceSaves.current > 0) return;
    confirmed.current = { look: bot.look, color: bot.color };
    wanted.current = { look: bot.look, color: bot.color };
  }, [bot.look, bot.color]);
  const queueAppearanceSave = () => {
    appearanceSaves.current += 1;
    void enqueue("appearance", saveAppearance).finally(() => {
      appearanceSaves.current -= 1;
    });
  };

  async function saveName() {
    const draft = stateRef.current.name;
    const current = botRef.current;
    if (current.isDefault || current.status !== "active") return;
    if (!stateRef.current.edited.name) return;
    if (normalizeBotName(draft) === current.name) {
      // Back to the stored name, however it got there: no longer an edit to save.
      dispatch({ type: "reset", field: "name", text: current.name });
      return;
    }
    if (botNameProblem(draft)) {
      dispatch({ type: "name-tried" });
      return;
    }
    dispatch({ type: "save-started", field: "name" });
    const result = await renameBotFromClient(current.id, draft);
    if (!result.ok) {
      dispatch({ type: "save-failed", field: "name", error: result.error });
      announceRef.current(botManagementErrorCopy(result.error));
      return;
    }
    // Known at once, for a save already queued behind this one.
    botRef.current = { ...botRef.current, name: result.value };
    changedRef.current({ name: result.value });
    dispatch({
      type: "save-succeeded",
      field: "name",
      text: stateRef.current.name === draft ? result.value : undefined,
    });
    announceRef.current(`Renamed to ${result.value}.`);
  }

  async function saveJob() {
    const draft = stateRef.current.job;
    const current = botRef.current;
    if (current.status !== "active") return;
    if (!stateRef.current.edited.job) return;
    if (normalizeBotJob(draft) === current.job) {
      dispatch({ type: "reset", field: "job", text: current.job });
      return;
    }
    if (botJobProblem(draft)) return;
    dispatch({ type: "save-started", field: "job" });
    const result = await updateBotProfileFromClient(current.id, { job: draft });
    if (!result.ok) {
      dispatch({ type: "save-failed", field: "job", error: result.error });
      announceRef.current(botManagementErrorCopy(result.error));
      return;
    }
    botRef.current = { ...botRef.current, job: result.value.job };
    changedRef.current({ job: result.value.job });
    dispatch({
      type: "save-succeeded",
      field: "job",
      text: stateRef.current.job === draft ? result.value.job : undefined,
    });
    announceRef.current("Job saved.");
  }

  async function saveAppearance() {
    const current = botRef.current;
    const want = { ...wanted.current };
    const patch: { look?: BotLook; color?: BotColor } = {};
    if (want.look !== confirmed.current.look) patch.look = want.look;
    if (want.color !== confirmed.current.color) patch.color = want.color;
    if (patch.look === undefined && patch.color === undefined) return;
    dispatch({ type: "save-started", field: "appearance" });
    const result = await updateBotProfileFromClient(
      current.id,
      patch as { look: BotLook } | { color: BotColor },
    );
    if (!result.ok) {
      // Show what is stored again; a later pick starts from it.
      wanted.current = { ...confirmed.current };
      changedRef.current({ ...confirmed.current });
      dispatch({ type: "save-failed", field: "appearance", error: result.error });
      announceRef.current(botManagementErrorCopy(result.error));
      return;
    }
    confirmed.current = { look: result.value.look, color: result.value.color };
    const changedSince = wanted.current.look !== want.look || wanted.current.color !== want.color;
    if (changedSince) return queueAppearanceSave();
    // Said again once stored: a read of the thread that landed mid-save showed the old look.
    changedRef.current({ ...confirmed.current });
    dispatch({ type: "save-succeeded", field: "appearance" });
  }

  function choose(patch: { look: BotLook } | { color: BotColor }) {
    const current = botRef.current;
    if (current.isDefault || current.status !== "active") return;
    wanted.current = { ...wanted.current, ...patch };
    changedRef.current(patch);
    dispatch({ type: "appearance-chosen" });
    queueAppearanceSave();
  }

  return {
    state,
    editName: (text: string) => dispatch({ type: "edited", field: "name", text }),
    editJob: (text: string) => dispatch({ type: "edited", field: "job", text }),
    commitName: () => enqueue("name", saveName),
    commitJob: () => enqueue("job", saveJob),
    chooseLook: (look: BotLook) => choose({ look }),
    chooseColor: (color: BotColor) => choose({ color }),
    /** Saves whatever the member typed and has not left yet (the panel is closing). */
    flush: () => Promise.all([enqueue("name", saveName), enqueue("job", saveJob)]),
  };
}

export type BotProfileEditor = ReturnType<typeof useBotProfileEditor>;
