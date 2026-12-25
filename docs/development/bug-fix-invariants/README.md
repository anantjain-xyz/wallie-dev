# Bug-fix invariants

One entry per bug fixed on `main` (up to `fdac584a2`): the rule the bug broke, the test that now holds the rule, and what that test reported when the original bug was put back.

| Area                                                                       | Fixes | Property test | Example test | No test | Not a bug |
| -------------------------------------------------------------------------- | ----- | ------------- | ------------ | ------- | --------- |
| [Database functions, policies and migrations](database.md)                 | 125   | 124           | 0            | 0       | 1         |
| [Worker daemon and Cloudflare dispatch](worker.md)                         | 30    | 30            | 0            | 0       | 0         |
| [Pipeline, agent runners, sandboxes and evidence](lib.md)                  | 142   | 142           | 0            | 0       | 0         |
| [Integrations, bots, factory and shared library code](lib-integrations.md) | 107   | 107           | 0            | 0       | 0         |
| [Route handlers and pages](app-and-routes.md)                              | 86    | 85            | 0            | 0       | 1         |
| [Feature UI](features.md)                                                  | 448   | 434           | 1            | 11      | 2         |
| [Scripts, CI and configuration](tooling.md)                                | 83    | 77            | 5            | 1       | 0         |
| [Fixes to code that no longer exists](removed-code.md)                     | 63    | 53            | 1            | 8       | 1         |
| Total                                                                      | 1084  | 1052          | 7            | 20      | 5         |

21 more fixes are still being worked through and are not listed yet.

## How each entry was proven

1. The named test passes on the current code.
2. The faulty logic from before the fix is put back (in the source file, or in the database function inside the test's transaction).
3. The same named test must then fail by assertion, three times out of three for TypeScript and once for SQL, which uses fixed inputs. "With the bug back" quotes that failure.

A fix with several independent parts has one proof per part. "Example test" means the behaviour has no range of inputs to generate. "No test" always comes with the reason.

This is a record, not a gate: nothing reads these files. Update an entry when you replace the test it names.
