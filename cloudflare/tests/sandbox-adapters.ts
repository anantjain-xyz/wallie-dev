// The sandbox provider adapters load lazily through `loadSandboxProviderDriver`,
// and a cold load transforms and evaluates the whole provider SDK. Inside a test
// that load counts against the 5 s test timeout; on a loaded machine it alone
// can take longer, and the timed-out test keeps running into the next one.
// Importing this module loads every adapter while the test file is collected,
// which has no timeout. A file that cannot load an adapter under workerd still
// fails, and the lazy loader then returns the already-evaluated module.
import "@/lib/sandbox/daytona";
import "@/lib/sandbox/e2b";
import "@/lib/sandbox/vercel";
