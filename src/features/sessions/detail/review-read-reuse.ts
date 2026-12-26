/** A tab return fires its focus and recovery reads about 200 ms apart. */
const TAB_RETURN_MS = 1_000;

/**
 * Spares a review hook the reads another trigger has just made. It never delays a read, so
 * approval controls learn about a change exactly as soon as they would without it.
 */
export function createReviewReadReuse() {
  let channelLive = false;
  let focusRead: Promise<unknown> | null = null;
  let focusedAt = 0;
  let lastCommit: string | undefined;

  return {
    /** Call as each read starts: only the newest one can stand in for another. */
    started() {
      focusRead = null;
    },
    /** Keep the read a window focus started, for the recovery read of the same tab return. */
    focused(read: Promise<unknown>) {
      focusRead = read;
      focusedAt = Date.now();
      const clear = () => {
        if (focusRead === read) focusRead = null;
      };
      void read.then(clear, clear);
    },
    /** A read from before the channel's latest status may have missed changes in between. */
    channel(status: string) {
      channelLive = status === "SUBSCRIBED";
      focusRead = null;
    },
    /**
     * The focus read of this tab return, if the live channel has reported every change since it
     * started. An older one may be stalled, so recovery replaces it.
     */
    recoveryRead: () => (channelLive && Date.now() - focusedAt < TAB_RETURN_MS ? focusRead : null),
    /**
     * Whether another event of the same transaction already started a read. That read began after
     * the commit, so it includes this row too.
     */
    alreadyRead(payload?: { commit_timestamp?: string }) {
      const commit = payload?.commit_timestamp;
      if (commit && commit === lastCommit) return true;
      lastCommit = commit;
      return false;
    },
  };
}
