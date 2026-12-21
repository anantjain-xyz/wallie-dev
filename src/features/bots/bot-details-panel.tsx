"use client";

import {
  useEffect,
  useId,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";

import { Dialog, DialogContent } from "@/components/ui/dialog";
import { useDiscardChangesDialog } from "@/components/ui/discard-changes-dialog";
import { useOptionalLiveRegion } from "@/components/ui/live-region";
import { cn } from "@/lib/utils";

import { BotBriefsSection } from "./bot-briefs-section";
import { setBotArchivedFromClient } from "./bot-management-client";
import { botManagementErrorCopy } from "./bot-management-contracts";
import { BotMemorySection } from "./bot-memory-section";
import { BotModelSection } from "./bot-model-section";
import { useBotProfileEditor, type BotProfileChange } from "./bot-profile-state";
import { BotProfileTab, initialBotArchiveState, type BotArchiveState } from "./bot-profile-tab";
import {
  botSettingsApiPath,
  botSettingsErrorFromResponse,
  type BotInstructionsSaved,
  type BotSettingsPayload,
} from "./bot-settings-contracts";
import { BotSettingsPanel } from "./bot-settings-panel";
import {
  botSettingsDirty,
  botSettingsReducer,
  botSettingsSaveErrorCopy,
  initialBotSettingsState,
} from "./bot-settings-state";
import { BotSummarySection } from "./bot-summary-section";
import type { BotSummary } from "./bot-thread-contracts";

export const BOT_DETAILS_TABS = ["profile", "instructions", "memory", "usage"] as const;
export type BotDetailsTab = (typeof BOT_DETAILS_TABS)[number];

const TAB_LABELS: Record<BotDetailsTab, string> = {
  profile: "Profile",
  instructions: "Instructions",
  memory: "Memory",
  usage: "Usage",
};

/** What changed about the bot, once stored (a look or colour shows at once). */
export type BotDetailsChange = BotProfileChange & { status?: "active" | "archived" };

const SECTION = "mt-6 border-t border-border pt-5";

/**
 * The bot's Details, beside its conversation (a sheet on narrow screens), in four tabs:
 * Profile (name, job, look and colour, archive; `rename_bot`, `set_bot_profile`,
 * `archive_bot`, `unarchive_bot`), Instructions (the owner's instructions, guarded by the
 * revision it read, with the model and, on the default bot, briefs), Memory (notes and the
 * thread summary) and Usage (`get_bot_usage` and the member's spend). It keeps its tab while it
 * stays mounted. Closing saves a name or job still being typed, and asks first about unsaved
 * instructions.
 */
export function BotDetailsPanel({
  bot,
  closeRef,
  defaultTab = "profile",
  onBotChanged,
  onOpenChange,
  open,
}: {
  bot: BotSummary;
  /**
   * Filled with the panel's own close while it is mounted, so the header's Details button can
   * close it the way its close button does: saving a field in progress and asking about
   * unsaved instructions.
   */
  closeRef?: RefObject<(() => void) | null>;
  defaultTab?: BotDetailsTab;
  onBotChanged: (change: BotDetailsChange) => void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) {
  const id = useId();
  const archived = bot.status !== "active";
  const [state, dispatch] = useReducer(botSettingsReducer, initialBotSettingsState);
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);
  const { announce } = useOptionalLiveRegion();
  const { confirmDiscard, dialog: discardDialog } = useDiscardChangesDialog();
  const loadRef = useRef<AbortController | null>(null);
  const profile = useBotProfileEditor({ announce, bot, onBotChanged });
  const [archive, setArchive] = useState<BotArchiveState>(initialBotArchiveState);
  const [tab, setTab] = useState<BotDetailsTab>(defaultTab);
  // Tabs stay mounted once seen, so going back does not load them again.
  const [seen, setSeen] = useState<ReadonlySet<BotDetailsTab>>(() => new Set([defaultTab]));
  const tabRefs = useRef(new Map<BotDetailsTab, HTMLButtonElement>());

  function selectTab(next: BotDetailsTab, focus = false) {
    setTab(next);
    setSeen((current) => (current.has(next) ? current : new Set([...current, next])));
    setArchive((current) => (current.confirming ? { ...current, confirming: false } : current));
    if (focus) tabRefs.current.get(next)?.focus();
  }

  function tabKeys(event: KeyboardEvent<HTMLElement>) {
    const index = BOT_DETAILS_TABS.indexOf(tab);
    const last = BOT_DETAILS_TABS.length - 1;
    let next: number | null = null;
    if (event.key === "ArrowRight") next = index >= last ? 0 : index + 1;
    if (event.key === "ArrowLeft") next = index <= 0 ? last : index - 1;
    if (event.key === "Home") next = 0;
    if (event.key === "End") next = last;
    if (next === null) return;
    event.preventDefault();
    selectTab(BOT_DETAILS_TABS[next]!, true);
  }

  async function setArchived(next: boolean) {
    setArchive((current) => ({ ...current, pending: true, error: null }));
    const result = await setBotArchivedFromClient(bot.id, next);
    if (!result.ok) {
      setArchive((current) => ({ ...current, pending: false, error: result.error }));
      announce(botManagementErrorCopy(result.error));
      return;
    }
    setArchive(initialBotArchiveState);
    onBotChanged({ status: result.value });
    announce(next ? `${bot.name} is archived.` : `${bot.name} is active again.`);
  }

  async function load() {
    loadRef.current?.abort();
    const controller = new AbortController();
    loadRef.current = controller;
    dispatch({ type: "load-started" });
    try {
      const response = await fetch(botSettingsApiPath(bot.id), {
        cache: "no-store",
        signal: controller.signal,
      });
      const body: unknown = await response.json().catch(() => null);
      if (controller.signal.aborted) return;
      if (!response.ok) {
        dispatch({
          type: "load-failed",
          error: botSettingsErrorFromResponse(response.status, body),
        });
        return;
      }
      dispatch({ type: "loaded", payload: body as BotSettingsPayload });
    } catch {
      if (!controller.signal.aborted) dispatch({ type: "load-failed", error: "network" });
    }
  }

  // Each opening reads fresh usage; an edit in progress is kept.
  const loadOnOpen = useRef(load);
  useEffect(() => {
    loadOnOpen.current = load;
  });
  useEffect(() => {
    if (!open) return;
    void loadOnOpen.current();
    return () => loadRef.current?.abort();
  }, [open]);

  async function save() {
    const current = stateRef.current;
    if (current.saving || !current.saved) return;
    dispatch({ type: "save-started" });
    try {
      const response = await fetch(botSettingsApiPath(bot.id), {
        body: JSON.stringify({
          instructions: current.draft,
          expectedRevision: current.saved.revision,
        }),
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        method: "PUT",
      });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const error = botSettingsErrorFromResponse(response.status, body);
        dispatch({ type: "save-failed", error });
        announce(botSettingsSaveErrorCopy(error, bot.name));
        return;
      }
      dispatch({ type: "save-succeeded", saved: body as BotInstructionsSaved });
      announce(`Instructions saved. ${bot.name} uses them from your next message.`);
    } catch {
      dispatch({ type: "save-failed", error: "network" });
      announce(botSettingsSaveErrorCopy("network", bot.name));
    }
  }

  function requestOpenChange(next: boolean) {
    if (next) {
      onOpenChange(true);
      return;
    }
    // A name or job the member is still in saves as they leave, as it would on blur.
    void profile.flush();
    setArchive((current) => ({ ...current, confirming: false }));
    if (!botSettingsDirty(stateRef.current) || archived) {
      onOpenChange(false);
      return;
    }
    confirmDiscard({
      actionLabel: "Discard and close",
      description: "Your edits to the instructions haven’t been saved.",
      onDiscard: () => {
        dispatch({ type: "cancelled" });
        onOpenChange(false);
      },
      title: "Close without saving?",
    });
  }

  useLayoutEffect(() => {
    if (!closeRef) return;
    closeRef.current = () => requestOpenChange(false);
    return () => {
      closeRef.current = null;
    };
  });

  const settingsProps = {
    archived,
    botName: bot.name,
    onCancel: () => dispatch({ type: "cancelled" }),
    onChange: (text: string) => dispatch({ type: "edited", text }),
    onReload: () => void load(),
    onSave: () => void save(),
    state,
  };

  const panels: Record<BotDetailsTab, () => ReactNode> = {
    profile: () => (
      <BotProfileTab
        archive={archive}
        bot={bot}
        editor={profile}
        onArchive={() => void setArchived(true)}
        onAskArchive={() =>
          setArchive((current) => ({ ...current, confirming: true, error: null }))
        }
        onCancelArchive={() =>
          setArchive((current) => ({ ...current, confirming: false, error: null }))
        }
        onUnarchive={() => void setArchived(false)}
      />
    ),
    instructions: () => (
      <>
        <BotSettingsPanel {...settingsProps} part="instructions" />
        <BotModelSection
          archived={archived}
          botId={bot.id}
          botName={bot.name}
          className={SECTION}
        />
        {/* Only the default bot writes briefs; other bots do not show the switch. */}
        {bot.isDefault ? (
          <BotBriefsSection botId={bot.id} botName={bot.name} className={SECTION} />
        ) : null}
      </>
    ),
    memory: () => (
      <>
        <BotMemorySection botId={bot.id} botName={bot.name} />
        <BotSummarySection botId={bot.id} botName={bot.name} className={SECTION} />
      </>
    ),
    usage: () => <BotSettingsPanel {...settingsProps} part="usage" />,
  };

  return (
    <>
      <Dialog onOpenChange={requestOpenChange} open={open}>
        <DialogContent
          bodyClassName="pt-0 max-sm:pt-0"
          closeLabel="Close details"
          data-bot-details=""
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            tabRefs.current.get(tab)?.focus({ preventScroll: true });
          }}
          title={
            <>
              Details<span className="sr-only">: {bot.name}</span>
            </>
          }
          variant="drawer"
        >
          <div
            aria-label={`${bot.name} details`}
            className="sticky top-0 z-[1] -mx-5 flex gap-1 border-b border-border bg-overlay px-3 max-sm:-mx-[var(--overlay-gutter-inline)] max-sm:px-[calc(var(--overlay-gutter-inline)-0.5rem)]"
            onKeyDown={tabKeys}
            role="tablist"
          >
            {BOT_DETAILS_TABS.map((name) => {
              const selected = name === tab;
              return (
                <button
                  aria-controls={`${id}-${name}-panel`}
                  aria-selected={selected}
                  className={cn(
                    "-mb-px min-h-11 border-b-2 px-2 pt-2.5 pb-2 text-sm outline-none transition-colors duration-150 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent",
                    selected
                      ? "border-foreground font-semibold text-foreground"
                      : "border-transparent font-medium text-muted hover:text-foreground",
                  )}
                  data-bot-details-tab={name}
                  id={`${id}-${name}-tab`}
                  key={name}
                  onClick={() => selectTab(name)}
                  ref={(element) => {
                    if (element) tabRefs.current.set(name, element);
                    else tabRefs.current.delete(name);
                  }}
                  role="tab"
                  tabIndex={selected ? 0 : -1}
                  type="button"
                >
                  {TAB_LABELS[name]}
                </button>
              );
            })}
          </div>
          {BOT_DETAILS_TABS.map((name) =>
            seen.has(name) ? (
              <div
                aria-labelledby={`${id}-${name}-tab`}
                className="pt-5"
                data-bot-details-panel={name}
                hidden={name !== tab}
                id={`${id}-${name}-panel`}
                key={name}
                role="tabpanel"
              >
                {panels[name]()}
              </div>
            ) : null,
          )}
        </DialogContent>
      </Dialog>
      {discardDialog}
    </>
  );
}
