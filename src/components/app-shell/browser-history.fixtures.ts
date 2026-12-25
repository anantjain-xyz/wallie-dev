export type HistoryEntry = { key: string; url: string };

/** The browser's history: Back and Forward ask the page through `navigate` before they commit. */
export class BrowserHistory extends EventTarget {
  constructor(
    readonly entries: readonly HistoryEntry[],
    public currentEntry: HistoryEntry,
  ) {
    super();
  }
  traverse(target: HistoryEntry) {
    const request = Object.assign(new Event("navigate", { cancelable: true }), {
      destination: { ...target, sameDocument: true },
      navigationType: "traverse",
    });
    if (!this.dispatchEvent(request)) return false;
    this.currentEntry = target;
    this.dispatchEvent(
      Object.assign(new Event("currententrychange"), { navigationType: "traverse" }),
    );
    window.dispatchEvent(new PopStateEvent("popstate"));
    return true;
  }
  traverseTo(key: string) {
    const moved = Promise.resolve().then(() => {
      if (!this.traverse(this.entries.find((entry) => entry.key === key)!))
        throw new DOMException("Prevented", "AbortError");
    });
    return { committed: moved, finished: moved };
  }
}
