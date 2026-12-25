// Vitest setup file: a property test repeats its scenario for many generated
// inputs, so the default 5 s limit, which suits one example, runs out on a busy
// machine. This is only a limit for hung runs; a property should finish in
// about three seconds on an idle machine.
import { expect, vi } from "vitest";

if (/\.invariants\.test\.tsx?$/.test(expect.getState().testPath ?? "")) {
  vi.setConfig({ testTimeout: 60_000 });
}
