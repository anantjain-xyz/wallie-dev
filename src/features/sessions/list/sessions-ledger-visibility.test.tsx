// @vitest-environment jsdom

import { act, cleanup, render, screen } from "@testing-library/react";
import { useEffect, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";

import {
  SessionsLedgerVisibilityProvider,
  useSessionsLedgerVisibility,
} from "@/features/sessions/list/sessions-ledger-visibility";

const latest: { current: ReturnType<typeof useSessionsLedgerVisibility> } = { current: null };
function Probe() {
  const visibility = useSessionsLedgerVisibility();
  useEffect(() => {
    latest.current = visibility;
  }, [visibility]);
  return null;
}

const ledger = (sessionIds: readonly string[], rows: ReactNode = null) => (
  <SessionsLedgerVisibilityProvider emptyFallback={<p>empty</p>} sessionIds={sessionIds}>
    <Probe />
    {rows}
  </SessionsLedgerVisibilityProvider>
);

afterEach(cleanup);

describe("SessionsLedgerVisibilityProvider", () => {
  it("ignores stale hidden ids from a prior result set", () => {
    const { rerender } = render(ledger(["a", "b"], <p>rows</p>));
    act(() => latest.current!.hideSession("a"));

    rerender(ledger(["c"], <p>rows</p>));

    expect(screen.queryByText("empty")).toBeNull();
    expect(screen.getByText("rows")).toBeTruthy();
    expect(latest.current!.hiddenCount).toBe(0);
  });

  it("keeps row islands mounted under the empty presentation", () => {
    render(
      ledger(
        ["a", "b"],
        <>
          <p>row a</p>
          <p>row b</p>
        </>,
      ),
    );
    const rows = [screen.getByText("row a"), screen.getByText("row b")];
    act(() => {
      latest.current!.hideSession("a");
      latest.current!.hideSession("b");
    });

    expect(screen.getByText("empty")).toBeTruthy();
    expect(rows.map((row) => row.isConnected)).toEqual([true, true]);

    act(() => latest.current!.showSession("a"));

    expect(screen.queryByText("empty")).toBeNull();
    expect(rows.map((row) => row.isConnected)).toEqual([true, true]);
  });

  it("marks only sessions that join the result set after it first rendered as arrivals", () => {
    const { rerender } = render(ledger(["a", "b"]));
    rerender(ledger(["c", "a", "b"]));

    expect(latest.current!.isArrival("a")).toBe(false);
    expect(latest.current!.isArrival("b")).toBe(false);
    expect(latest.current!.isArrival("c")).toBe(true);
  });
});
