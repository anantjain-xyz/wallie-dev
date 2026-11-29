import { AsyncLocalStorage } from "node:async_hooks";

export type OutboundWebSocketFailure = {
  phase: "upgrade" | "midstream";
  status?: number;
  closeCode?: number;
};

export type OutboundWebSocketTrace = {
  started?: true;
  failure?: OutboundWebSocketFailure;
};

export const outboundWebSocketTrace = new AsyncLocalStorage<OutboundWebSocketTrace>();
