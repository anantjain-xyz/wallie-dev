import { vi } from "vitest";

import type { BotThreadMessage, BotThreadPage } from "./bot-thread-contracts";

export const testBot = {
  id: "bot",
  name: "Wallie",
  status: "active",
  isDefault: true,
  job: "",
  look: "classic",
  color: "indigo",
} as const;

export const testPage = (
  messages: BotThreadMessage[] = [],
  extra: Partial<BotThreadPage> = {},
): BotThreadPage => ({
  bot: testBot,
  messages,
  turns: [],
  hasOlder: false,
  hasMoreNewer: false,
  ...extra,
});

/** BotChatView's required props besides `state`. A test passes the handlers it checks itself. */
export const chatViewProps = {
  canManageWorkspace: true,
  initialNow: "2026-12-19T10:00:00.000Z",
  olderStatus: "idle",
  onConfirmCard: vi.fn(),
  onDismissCard: vi.fn(),
  onDismissPending: vi.fn(),
  onLoadOlder: vi.fn(),
  onRetryCardRecord: vi.fn(),
  onSend: vi.fn(),
  workspaceSlug: "acme",
} as const;
