"use client";

import type { FlashMessage } from "@/features/settings/settings-types";
import { useApiAction } from "@/features/settings/use-api-action";
import type {
  UpsertWorkspaceSecretResponse,
  WorkspaceSecretPreview,
} from "@/lib/secrets/contracts";

export const LINEAR_KEY_ACCEPTED = "Linear accepted the API key.";

/** Saves the workspace's Linear API key, then tests it; the saved key can also be tested alone. */
export function useLinearKeyActions({
  onSaved,
  onTested,
  setFeedback,
  workspaceId,
}: {
  /** Runs before the saved key is tested. */
  onSaved: (secret: WorkspaceSecretPreview) => Promise<void> | void;
  onTested?: (result: "passed" | "failed") => void;
  setFeedback: (message: FlashMessage) => void;
  workspaceId: string;
}) {
  const testKey = useApiAction<{ ok: true }, [afterSave: boolean]>({
    call: () =>
      fetch(`/api/linear/test-connection?workspaceId=${encodeURIComponent(workspaceId)}`, {
        method: "POST",
      }),
    errorText: (_error, [afterSave]) =>
      afterSave
        ? "Key saved, but Wallie couldn’t verify it with Linear. Check the key or test again."
        : "Wallie couldn’t verify the key with Linear. Check the key or test again.",
    safeError: {
      messages: {
        "Set LINEAR_API_KEY in workspace secrets first.":
          "Save a Linear API key before testing the connection.",
      },
    },
    onError: (message, _error, [afterSave]) => {
      onTested?.("failed");
      if (afterSave && !message.startsWith("Key saved")) {
        setFeedback({ kind: "error", text: `Key saved. ${message}` });
      }
    },
    onSuccess: (payload) => {
      if (payload.ok !== true) throw new Error("Missing Linear verification result");
      onTested?.("passed");
    },
    setFlashMessage: setFeedback,
    successText: LINEAR_KEY_ACCEPTED,
  });

  const saveKey = useApiAction<UpsertWorkspaceSecretResponse, [string]>({
    call: (value) =>
      fetch("/api/secrets", {
        body: JSON.stringify({ key: "LINEAR_API_KEY", value, workspaceId }),
        headers: { "Content-Type": "application/json" },
        method: "POST",
      }),
    errorText: "Couldn’t save the Linear API key. Try again.",
    safeError: {
      unconfirmed:
        "Couldn’t confirm the key was saved. Refresh and check the saved key before trying again.",
    },
    onSuccess: async (payload) => {
      if (payload.secret?.key !== "LINEAR_API_KEY") throw new Error("Missing Linear key receipt");
      await onSaved(payload.secret);
      await testKey.run(true);
    },
    setFlashMessage: setFeedback,
    successText: null,
  });

  return { saveKey, testKey };
}
