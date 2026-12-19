/** Bot turns one worker process runs at once. */
export const MAX_CONCURRENT_BOT_TURNS = 4;

/**
 * Runs up to `maxConcurrent` bot turns at once. `fill()` starts one claim
 * probe; each probe that claims a turn starts the next probe right away, so a
 * burst of messages from several members runs in parallel instead of in turn.
 * A finished turn probes again too: it frees a slot, and it may be what the
 * same bot's next queued turn was waiting for. A probe that claims nothing
 * ends the chain, so an idle queue is not polled.
 * `track` receives every run so the runtime can wait for it on shutdown.
 */
export function createBotTurnPool({
  drain,
  track,
  maxConcurrent = MAX_CONCURRENT_BOT_TURNS,
  isStopping = () => false,
}: {
  drain: (options: { onClaimed: () => void }) => Promise<boolean>;
  track: (run: () => Promise<void>) => void;
  maxConcurrent?: number;
  isStopping?: () => boolean;
}) {
  let active = 0;
  let running = 0;
  let lastClaimAt = Number.NEGATIVE_INFINITY;
  let probing = false;

  function fill() {
    if (probing || active >= maxConcurrent || isStopping()) return;
    probing = true;
    active++;
    track(async () => {
      let claimed = false;
      try {
        await drain({
          onClaimed: () => {
            claimed = true;
            running++;
            lastClaimAt = Date.now();
            probing = false;
            fill();
          },
        });
      } finally {
        if (claimed) running--;
        else probing = false;
        active--;
        if (claimed) fill();
      }
    });
  }

  return {
    fill,
    /** Claim probes and running turns. */
    active: () => active,
    /** True while a turn runs or one was claimed within `windowMs`. */
    busy: (windowMs = 30_000) => running > 0 || Date.now() - lastClaimAt < windowMs,
  };
}
