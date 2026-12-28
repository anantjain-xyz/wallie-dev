"use client";

import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button } from "@/components/ui/button";
import {
  botSpendDraftOf,
  botSpendDraftProblemCopy,
  parseBotSpendDraft,
  readWorkspaceBotSpendLimits,
  workspaceBotSpendApiPath,
  workspaceBotSpendErrorCopy,
  workspaceBotSpendErrorFromResponse,
  type BotSpendDraft,
  type WorkspaceBotSpendPayload,
  type WorkspaceBotSpendUpdate,
} from "@/features/settings/bot-spend-contracts";
import { WorkspaceBotSpendTable } from "@/features/settings/bot-spend-table";
import type { FlashMessage } from "@/features/settings/settings-types";
import { InlineActionMessage, Section } from "@/features/settings/settings-ui";
import { formatBotCost } from "@/features/bots/bot-settings-state";

export type BotSpendSectionViewProps = {
  load: "loading" | "failed" | "ready";
  payload: WorkspaceBotSpendPayload | null;
  draft: BotSpendDraft;
  saving: boolean;
  message: FlashMessage | null;
  onDraftChange: (draft: BotSpendDraft) => void;
  onDiscard: () => void;
  onReload: () => void;
  onSave: () => void;
};

function sameDraft(a: BotSpendDraft, b: BotSpendDraft) {
  return (
    a.dailyLimitUsd.trim() === b.dailyLimitUsd.trim() &&
    a.dailyModelCalls.trim() === b.dailyModelCalls.trim()
  );
}

function summary(payload: WorkspaceBotSpendPayload | null) {
  if (!payload) return undefined;
  const { limits } = payload;
  const dollars =
    limits.dailyLimitUsd === null
      ? "No spending limit"
      : `${formatBotCost(limits.dailyLimitUsd)} a day`;
  return `${dollars}, ${limits.dailyModelCalls.toLocaleString("en-US")} model calls a day per member`;
}

/**
 * Workspace → Usage & retention → Bot spending, as pure markup: the limits
 * form (read-only for members) and, for owners and admins, the workspace's
 * bot spend. `BotSpendSection` owns the requests.
 */
export function BotSpendSectionView({
  draft,
  load,
  message,
  onDiscard,
  onDraftChange,
  onReload,
  onSave,
  payload,
  saving,
}: BotSpendSectionViewProps) {
  const limitId = useId();
  const callsId = useId();
  const limitHelpId = useId();
  const callsHelpId = useId();
  const limits = payload?.limits ?? null;
  const canManage = limits?.canManage ?? false;
  const dirty = limits ? !sameDraft(draft, botSpendDraftOf(limits)) : false;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canManage || saving || !dirty) return;
    onSave();
  }

  return (
    <Section
      anchorId="bot-spending"
      disclosure={{
        attention: dirty ? "Unsaved changes" : undefined,
        open: dirty,
        summary: summary(payload),
      }}
      tagline="Bots answer on this workspace’s OpenRouter key. Limit what each member’s bots can use in a rolling 24 hours, across all of their bots."
      title="Bot spending"
    >
      <div className="space-y-6">
        {load === "loading" ? (
          <p aria-busy="true" className="text-sm text-muted" role="status">
            Loading bot spending…
          </p>
        ) : null}
        {load === "failed" ? (
          <Button className="ui-button" onClick={onReload} type="button">
            Retry loading
          </Button>
        ) : null}
        {load === "ready" && limits ? (
          <form
            className="ui-sheet space-y-4 p-4"
            data-bot-spend-form={canManage ? "manage" : "read"}
            onSubmit={submit}
          >
            {!canManage ? (
              <p className="text-[13px] text-muted">
                Only workspace owners and admins can change these limits.
              </p>
            ) : null}
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label className="block text-[13px] font-medium text-foreground" htmlFor={limitId}>
                  Spending limit per member, per 24 hours
                </label>
                <div className="flex items-center gap-1.5">
                  <span aria-hidden="true" className="text-sm text-muted">
                    $
                  </span>
                  <input
                    aria-describedby={limitHelpId}
                    className="ui-input"
                    disabled={!canManage || saving}
                    id={limitId}
                    inputMode="decimal"
                    onChange={(event) =>
                      onDraftChange({ ...draft, dailyLimitUsd: event.target.value })
                    }
                    placeholder="No limit"
                    value={draft.dailyLimitUsd}
                  />
                </div>
                <p className="text-xs text-muted" id={limitHelpId}>
                  US dollars, from $0.01 to $10,000. Leave it empty for no limit.
                </p>
              </div>
              <div className="space-y-1.5">
                <label className="block text-[13px] font-medium text-foreground" htmlFor={callsId}>
                  Model calls per member, per 24 hours
                </label>
                <input
                  aria-describedby={callsHelpId}
                  className="ui-input"
                  disabled={!canManage || saving}
                  id={callsId}
                  inputMode="numeric"
                  onChange={(event) =>
                    onDraftChange({ ...draft, dailyModelCalls: event.target.value })
                  }
                  value={draft.dailyModelCalls}
                />
                <p className="text-xs text-muted" id={callsHelpId}>
                  Always on: 1 to {limits.bounds.maxDailyModelCalls.toLocaleString("en-US")}. The
                  default is {limits.defaultDailyModelCalls.toLocaleString("en-US")}.
                </p>
              </div>
            </div>
            <div className="space-y-1 text-xs leading-5 text-muted">
              <p>
                When a member reaches a limit, their bots stop before the next model call and say
                when they can reply again. A reply that is already running can go past the dollar
                limit by one model call, because a call’s cost is known only after it answers.
              </p>
              <p>
                Some models don’t report cost. Calls without a recorded cost can’t count toward the
                dollar limit, so the model call limit always applies.
              </p>
            </div>
            {canManage ? (
              <div className="flex flex-wrap gap-3">
                <Button className="ui-button-primary" disabled={saving || !dirty} type="submit">
                  <ActionButtonLabel idle="Save limits" pending={saving} pendingLabel="Saving…" />
                </Button>
                {dirty ? (
                  <Button className="ui-button" disabled={saving} onClick={onDiscard} type="button">
                    Discard changes
                  </Button>
                ) : null}
              </div>
            ) : null}
          </form>
        ) : null}
        <InlineActionMessage message={message} />
        {load === "ready" && payload?.spend ? (
          <section aria-label="Workspace bot spend" className="space-y-2">
            <h3 className="text-sm font-semibold text-foreground">Workspace bot spend</h3>
            <WorkspaceBotSpendTable spend={payload.spend} />
          </section>
        ) : null}
      </div>
    </Section>
  );
}

/** Loads and saves the workspace's bot spending limits through its route. */
export function BotSpendSection({ workspaceId }: { workspaceId: string }) {
  const [load, setLoad] = useState<BotSpendSectionViewProps["load"]>("loading");
  const [payload, setPayload] = useState<WorkspaceBotSpendPayload | null>(null);
  const [draft, setDraft] = useState<BotSpendDraft>({ dailyLimitUsd: "", dailyModelCalls: "" });
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<FlashMessage | null>(null);
  const [revision, setRevision] = useState(0);
  const savingRef = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(workspaceBotSpendApiPath(workspaceId), {
          cache: "no-store",
          signal: controller.signal,
        });
        const body: unknown = await response.json().catch(() => null);
        if (controller.signal.aborted) return;
        if (!response.ok) {
          setLoad("failed");
          setMessage({
            kind: "error",
            text: workspaceBotSpendErrorCopy(
              workspaceBotSpendErrorFromResponse(response.status, body),
              "load",
            ),
          });
          return;
        }
        const next = (body ?? {}) as Partial<WorkspaceBotSpendPayload>;
        const limits = readWorkspaceBotSpendLimits(next.limits);
        if (!limits) throw new Error("invalid");
        setPayload({ limits, spend: next.spend ?? null });
        setDraft(botSpendDraftOf(limits));
        setLoad("ready");
      } catch {
        if (controller.signal.aborted) return;
        setLoad("failed");
        setMessage({ kind: "error", text: workspaceBotSpendErrorCopy("network", "load") });
      }
    })();
    return () => controller.abort();
  }, [revision, workspaceId]);

  /** Reads the stored limits again; `keep` is a message to show over the reload. */
  const reload = useCallback((keep: FlashMessage | null = null) => {
    setLoad((current) => (current === "ready" ? "ready" : "loading"));
    setMessage(keep);
    setRevision((value) => value + 1);
  }, []);

  async function save() {
    if (!payload || savingRef.current) return;
    const parsed = parseBotSpendDraft(draft);
    if (!parsed.ok) {
      setMessage({ kind: "error", text: botSpendDraftProblemCopy(parsed.problem) });
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setMessage(null);
    try {
      const response = await fetch(workspaceBotSpendApiPath(workspaceId), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          dailyLimitUsd: parsed.dailyLimitUsd,
          dailyModelCalls: parsed.dailyModelCalls,
          expectedRevision: payload.limits.revision,
        } satisfies WorkspaceBotSpendUpdate),
      });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const code = workspaceBotSpendErrorFromResponse(response.status, body);
        const failure: FlashMessage = {
          kind: "error",
          text: workspaceBotSpendErrorCopy(code, "save"),
        };
        // Someone else saved meanwhile: show what is stored now.
        if (code === "stale") reload(failure);
        else setMessage(failure);
        return;
      }
      const saved = readWorkspaceBotSpendLimits((body as { limits?: unknown } | null)?.limits);
      if (!saved) {
        setMessage({ kind: "error", text: "Couldn’t confirm the limits were saved. Reload them." });
        return;
      }
      setPayload({ limits: saved, spend: payload.spend });
      setDraft(botSpendDraftOf(saved));
      setMessage({
        kind: "success",
        text: "Limits saved. They apply from each member’s next model call.",
      });
    } catch {
      setMessage({ kind: "error", text: workspaceBotSpendErrorCopy("network", "save") });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  return (
    <BotSpendSectionView
      draft={draft}
      load={load}
      message={message}
      onDiscard={() => {
        if (payload) setDraft(botSpendDraftOf(payload.limits));
        setMessage(null);
      }}
      onDraftChange={(next) => {
        setDraft(next);
        setMessage(null);
      }}
      onReload={() => reload()}
      onSave={() => void save()}
      payload={payload}
      saving={saving}
    />
  );
}
