// Vitest setup file: a user-event call can never act on a later test.
//
// When a test times out, Vitest abandons its async function without stopping
// it. An unfinished `user.type` then keeps dispatching keystrokes to whatever
// element is focused next, which belongs to the following test, and the two
// tests' input interleaves ("Keep my reply draft." + "Keep this selection…"
// became "yK ederpa ftth.is selection"). That turns one timeout into a second,
// misleading failure.
//
// Every user-event call (setup instances and direct `userEvent.click()` alike)
// runs inside Testing Library's `asyncWrapper`, and every event it dispatches
// goes through `eventWrapper`. Remember which test started the call, and refuse
// to dispatch once that test has finished. The leftover call rejects at its next
// event, which Vitest ignores because it already abandoned that test.
import { AsyncLocalStorage } from "node:async_hooks";
import { afterEach } from "vitest";

if (typeof document !== "undefined") {
  // Importing React Testing Library applies its act() wrappers first; wrap those.
  const { configure, getConfig } = await import("@testing-library/react");
  const startedInTest = new AsyncLocalStorage<number>();
  let currentTest = 0;
  const { asyncWrapper, eventWrapper } = getConfig();

  configure({
    asyncWrapper: (callback) => startedInTest.run(currentTest, () => asyncWrapper(callback)),
    eventWrapper: (callback) => {
      const test = startedInTest.getStore();
      if (test !== undefined && test !== currentTest) {
        throw new Error("Dropped user input from a test that already finished.");
      }
      return eventWrapper(callback);
    },
  });

  afterEach(() => {
    currentTest++;
  });
}
