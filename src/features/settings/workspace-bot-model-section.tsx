"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { botModelDefaultLabel } from "@/features/bots/bot-model-contracts";
import {
  BotModelPicker,
  botModelDetailsOf,
  botModelWarning,
} from "@/features/bots/bot-model-picker";
import {
  readWorkspaceBotModel,
  workspaceBotModelApiPath,
  workspaceBotModelErrorCopy,
  workspaceBotModelErrorFromResponse,
  type WorkspaceBotModelUpdate,
} from "@/features/settings/bot-model-workspace-contracts";
import {
  useProviderModelCatalog,
  type ProviderModelCatalogState,
} from "@/features/settings/model-catalog-picker";
import type { FlashMessage } from "@/features/settings/settings-types";
import { InlineActionMessage, Section } from "@/features/settings/settings-ui";
import type { WorkspaceBotModel } from "@/lib/bots/workspace-model-contracts";

/** The picker while it is open: the model picked so far (null: no workspace default). */
export type WorkspaceBotModelChoosing = { draft: string | null } | null;

export type WorkspaceBotModelSectionViewProps = {
  load: "loading" | "failed" | "ready";
  botModel: WorkspaceBotModel | null;
  catalog: ProviderModelCatalogState;
  choosing: WorkspaceBotModelChoosing;
  saving: boolean;
  /** A save refused while the picker is open shows inside it; anything else below. */
  message: FlashMessage | null;
  onCancel: () => void;
  onPick: (model: string | null) => void;
  onReload: () => void;
  onSave: () => void;
  /** Opens the picker on the saved model. */
  onStart: () => void;
};

const DEPLOYMENT_DEFAULT = botModelDefaultLabel(null);

/**
 * Workspace → General → Bot model, as pure markup: the model every bot of
 * the workspace answers with when its owner chose none, and, for owners and
 * admins, the picker that changes it. `WorkspaceBotModelSection` owns the
 * requests; the `/dev/settings` fixtures render this directly.
 */
export function WorkspaceBotModelSectionView({
  botModel,
  catalog,
  choosing,
  load,
  message,
  onCancel,
  onPick,
  onReload,
  onSave,
  onStart,
  saving,
}: WorkspaceBotModelSectionViewProps) {
  const saved = botModel?.model ?? null;
  const canManage = botModel?.canManage ?? false;
  const details = botModelDetailsOf(catalog, saved);
  const warning = botModelWarning(catalog, saved);
  const pickerError = choosing !== null && message?.kind === "error" ? message.text : null;

  return (
    <Section
      anchorId="bot-model"
      tagline="The model this workspace’s bots answer with when their owner hasn’t chosen one. A bot’s own choice still wins. The workspace’s OpenRouter key pays, and Bot spending limits apply to every model."
      title="Bot model"
    >
      <div className="space-y-3" data-workspace-bot-model={canManage ? "manage" : "read"}>
        {load === "loading" ? (
          <p aria-busy="true" className="text-sm text-muted" role="status">
            Loading the bot model…
          </p>
        ) : null}
        {load === "failed" ? (
          <Button className="ui-button" onClick={onReload} type="button">
            Retry loading
          </Button>
        ) : null}
        {load === "ready" && botModel && choosing === null ? (
          <>
            <div
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-content border border-border px-3 py-2.5"
              data-workspace-bot-model-current={saved ?? ""}
            >
              <div className="grid min-w-0 flex-1 basis-56 gap-0.5">
                {saved === null ? (
                  <>
                    <span className="text-sm font-medium text-foreground">
                      {DEPLOYMENT_DEFAULT}
                    </span>
                    <span className="text-xs text-muted">
                      Bots without their own model run on the model this Wallie deployment chooses.
                      It can change when Wallie updates it.
                    </span>
                  </>
                ) : (
                  <>
                    <span className="font-mono text-xs wrap-anywhere text-foreground">{saved}</span>
                    {details ? (
                      <span className="text-xs wrap-anywhere text-muted">{details}</span>
                    ) : null}
                  </>
                )}
              </div>
              {canManage ? (
                <Button
                  className="ui-button min-h-9 shrink-0 text-sm"
                  onClick={onStart}
                  type="button"
                >
                  Change model
                </Button>
              ) : null}
            </div>
            {warning ? (
              <p className="text-xs text-warning" role="status">
                {warning}
              </p>
            ) : null}
            {!canManage ? (
              <p className="text-[13px] text-muted">
                Only workspace owners and admins can change the bot model. You can choose a model
                for each of your own bots in its Details.
              </p>
            ) : null}
          </>
        ) : null}
        {load === "ready" && botModel && choosing !== null ? (
          <BotModelPicker
            catalog={catalog}
            defaultDetails="No workspace default: bots without their own model run on the model this Wallie deployment chooses."
            defaultLabel={DEPLOYMENT_DEFAULT}
            draft={choosing.draft}
            error={pickerError}
            footnote="Applies from the next reply of every bot without its own model; a reply already running keeps its model. Prices are OpenRouter’s list prices per million tokens; a larger model costs more per reply."
            onCancel={onCancel}
            onPick={onPick}
            onSave={onSave}
            saved={saved}
            saving={saving}
          />
        ) : null}
        {pickerError ? null : <InlineActionMessage message={message} />}
      </div>
    </Section>
  );
}

async function readJson(response: Response) {
  try {
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
}

/** Loads and saves the workspace's default bot model through its route. */
export function WorkspaceBotModelSection({ workspaceId }: { workspaceId: string }) {
  const [load, setLoad] = useState<WorkspaceBotModelSectionViewProps["load"]>("loading");
  const [botModel, setBotModel] = useState<WorkspaceBotModel | null>(null);
  const [choosing, setChoosing] = useState<WorkspaceBotModelChoosing>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<FlashMessage | null>(null);
  const [revision, setRevision] = useState(0);
  const savingRef = useRef(false);
  // The catalog is fetched only to describe a chosen model, or to pick one.
  const catalog = useProviderModelCatalog(choosing !== null || (botModel?.model ?? null) !== null);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(workspaceBotModelApiPath(workspaceId), {
          cache: "no-store",
          signal: controller.signal,
        });
        const body = await readJson(response);
        if (controller.signal.aborted) return;
        if (!response.ok) {
          setLoad("failed");
          setMessage({
            kind: "error",
            text: workspaceBotModelErrorCopy(
              workspaceBotModelErrorFromResponse(response.status, body),
              "load",
            ),
          });
          return;
        }
        const next = readWorkspaceBotModel(body);
        if (!next) throw new Error("invalid");
        setBotModel(next);
        setLoad("ready");
      } catch {
        if (controller.signal.aborted) return;
        setLoad("failed");
        setMessage({ kind: "error", text: workspaceBotModelErrorCopy("network", "load") });
      }
    })();
    return () => controller.abort();
  }, [revision, workspaceId]);

  /** Reads the stored model again; `keep` is a message to show over the reload. */
  const reload = useCallback((keep: FlashMessage | null = null) => {
    setLoad((current) => (current === "ready" ? "ready" : "loading"));
    setMessage(keep);
    setRevision((value) => value + 1);
  }, []);

  async function save() {
    if (!botModel || choosing === null || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setMessage(null);
    try {
      const response = await fetch(workspaceBotModelApiPath(workspaceId), {
        method: "PUT",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: choosing.draft,
          expectedRevision: botModel.revision,
        } satisfies WorkspaceBotModelUpdate),
      });
      const body = await readJson(response);
      if (!response.ok) {
        const code = workspaceBotModelErrorFromResponse(response.status, body);
        const failure: FlashMessage = {
          kind: "error",
          text: workspaceBotModelErrorCopy(code, "save"),
        };
        if (code === "stale") {
          // Someone else saved meanwhile: show what is stored now.
          setChoosing(null);
          reload(failure);
          return;
        }
        setMessage(failure);
        return;
      }
      const stored = readWorkspaceBotModel(body);
      if (!stored) {
        setMessage({ kind: "error", text: "Couldn’t confirm the bot model was saved. Reload it." });
        return;
      }
      setBotModel(stored);
      setChoosing(null);
      setMessage({
        kind: "success",
        text: `Bot model saved. Bots without their own model answer with ${stored.model ?? DEPLOYMENT_DEFAULT} from their next reply.`,
      });
    } catch {
      setMessage({ kind: "error", text: workspaceBotModelErrorCopy("network", "save") });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  return (
    <WorkspaceBotModelSectionView
      botModel={botModel}
      catalog={catalog}
      choosing={choosing}
      load={load}
      message={message}
      onCancel={() => {
        setChoosing(null);
        setMessage(null);
      }}
      onPick={(draft) => {
        setChoosing({ draft });
        if (message?.kind === "error") setMessage(null);
      }}
      onReload={() => reload()}
      onSave={() => void save()}
      onStart={() => {
        if (!botModel) return;
        setChoosing({ draft: botModel.model });
        setMessage(null);
      }}
      saving={saving}
    />
  );
}
